//go:build js && wasm

// Command worker is the Cloudflare Workers entry (Go -> WebAssembly via github.com/syumai/workers).
// It is the ONLY package that imports workers-go (spec 7.3). Everything else is shared with the
// native server.
//
// STATUS: written against the workers-go API as documented at the time of writing, but NOT
// compiled or run in the build sandbox (no module download access). Milestone M0 must verify:
// Getenv/GetBinding signatures, D1 batch via syscall/js, sockets STARTTLS support, cron + fetch
// coexistence, WaitUntil, and CPU time on the Free plan. See architecture/decisions/ADR-0001.
package main

import (
	"context"
	"database/sql"
	"errors"
	"io"
	"log/slog"
	"net"
	"net/http"
	"os"
	"sync"
	"syscall/js"
	"time"

	"github.com/syumai/workers"
	"github.com/syumai/workers/cloudflare"
	"github.com/syumai/workers/cloudflare/cron"
	_ "github.com/syumai/workers/cloudflare/d1"
	"github.com/syumai/workers/cloudflare/r2"
	"github.com/syumai/workers/cloudflare/sockets"

	"qpp/api/internal/app"
	"qpp/api/internal/config"
	"qpp/api/internal/store"
)

var (
	once    sync.Once
	built   *app.Built
	handler http.Handler
	initErr error
)

func boot() {
	once.Do(func() {
		slog.SetDefault(slog.New(slog.NewJSONHandler(os.Stdout, nil)))
		cfg, err := config.Load(cloudflare.Getenv)
		if err != nil {
			initErr = err
			return
		}
		db, err := sql.Open("d1", "DB")
		if err != nil {
			initErr = err
			return
		}
		built, initErr = app.Build(cfg, app.Options{
			DB:          db,
			NativeBatch: d1Batch,
			Files:       r2Files{bucket: "FILES"},
			Dialer:      socketDialer,
			StartTLS:    false, // use SMTP_PORT=465 on Workers unless M0 proves STARTTLS works
			After: func(fn func(context.Context)) {
				cloudflare.WaitUntil(func() { fn(context.Background()) })
			},
		})
		if initErr != nil {
			return
		}
		if err := built.Startup(context.Background()); err != nil {
			initErr = err
			return
		}
		handler = built.API.Handler()
	})
}

func main() {
	http.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		boot()
		if initErr != nil {
			slog.Error("startup failed", "err", initErr)
			http.Error(w, `{"error":{"code":"internal","message":"Service is starting or misconfigured"}}`, http.StatusServiceUnavailable)
			return
		}
		handler.ServeHTTP(w, r)
	})
	workers.ServeNonBlock(nil)
	cron.ScheduleTaskNonBlock(func(ctx context.Context) error {
		boot()
		if initErr != nil {
			return initErr
		}
		ev, err := cron.NewEvent(ctx)
		if err != nil {
			return err
		}
		if ev.Cron == "0 2 * * *" {
			rep, err := built.Service.Daily(ctx)
			slog.Info("daily", "report", rep)
			return err
		}
		rep, err := built.Service.Sweep(ctx)
		slog.Info("sweep", "report", rep)
		return err
	})
	workers.Ready()
	select {}
}

// d1Batch runs statements with D1's native batch (one implicit transaction, spec 11.5).
func d1Batch(ctx context.Context, stmts []store.Stmt) error {
	db := cloudflare.GetBinding("DB")
	arr := js.Global().Get("Array").New()
	for _, s := range stmts {
		args := make([]any, len(s.Args))
		for i, a := range s.Args {
			args[i] = toJS(a)
		}
		arr.Call("push", db.Call("prepare", s.SQL).Call("bind", args...))
	}
	_, err := await(db.Call("batch", arr))
	return err
}

func toJS(v any) any {
	switch x := v.(type) {
	case nil:
		return js.Null()
	case int64:
		return float64(x)
	case int:
		return float64(x)
	case float64, string, bool:
		return x
	case []byte:
		return string(x)
	case time.Time:
		return x.UTC().Format("2006-01-02T15:04:05.000Z")
	}
	return js.Null()
}

func await(p js.Value) (js.Value, error) {
	type result struct {
		v   js.Value
		err error
	}
	ch := make(chan result, 1)
	var then, catch js.Func
	then = js.FuncOf(func(_ js.Value, args []js.Value) any {
		ch <- result{v: args[0]}
		return nil
	})
	catch = js.FuncOf(func(_ js.Value, args []js.Value) any {
		ch <- result{err: errors.New(args[0].Call("toString").String())}
		return nil
	})
	p.Call("then", then).Call("catch", catch)
	r := <-ch
	then.Release()
	catch.Release()
	return r.v, r.err
}

// r2Files implements service.Files on R2 (logos only).
type r2Files struct{ bucket string }

func (f r2Files) Put(_ context.Context, key string, data []byte, contentType string) error {
	b, err := r2.NewBucket(f.bucket)
	if err != nil {
		return err
	}
	_, err = b.Put(key, io.NopCloser(bytesReader(data)), &r2.PutOptions{HTTPMetadata: r2.HTTPMetadata{ContentType: contentType}})
	return err
}

func (f r2Files) Get(_ context.Context, key string) ([]byte, string, error) {
	b, err := r2.NewBucket(f.bucket)
	if err != nil {
		return nil, "", err
	}
	obj, err := b.Get(key)
	if err != nil {
		return nil, "", err
	}
	if obj == nil {
		return nil, "", errors.New("not found")
	}
	data, err := io.ReadAll(obj.Body)
	return data, obj.HTTPMetadata.ContentType, err
}

type byteReader struct {
	b []byte
	i int
}

func (r *byteReader) Read(p []byte) (int, error) {
	if r.i >= len(r.b) {
		return 0, io.EOF
	}
	n := copy(p, r.b[r.i:])
	r.i += n
	return n, nil
}

func bytesReader(b []byte) io.Reader { return &byteReader{b: b} }

// socketDialer opens SMTP connections with the Workers TCP sockets API.
func socketDialer(ctx context.Context, addr string, implicitTLS bool) (net.Conn, error) {
	mode := sockets.SecureTransportOff
	if implicitTLS {
		mode = sockets.SecureTransportOn
	}
	return sockets.Connect(ctx, addr, &sockets.SocketOptions{SecureTransport: mode})
}
