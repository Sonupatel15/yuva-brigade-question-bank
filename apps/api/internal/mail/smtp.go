package mail

import (
	"context"
	"crypto/tls"
	"errors"
	"fmt"
	"mime"
	"net"
	"net/smtp"
	"strings"
	"time"
)

// Dialer opens a TCP connection. Natively it is net.Dialer; on Workers it is the sockets API.
// implicitTLS is true for port 465; port 587 uses STARTTLS.
type Dialer func(ctx context.Context, addr string, implicitTLS bool) (net.Conn, error)

// NativeDialer dials with the standard library.
func NativeDialer(ctx context.Context, addr string, implicitTLS bool) (net.Conn, error) {
	d := &net.Dialer{Timeout: 15 * time.Second}
	if implicitTLS {
		host, _, _ := net.SplitHostPort(addr)
		return tls.DialWithDialer(d, "tcp", addr, &tls.Config{ServerName: host, MinVersion: tls.VersionTLS12})
	}
	return d.DialContext(ctx, "tcp", addr)
}

// SMTPTransport sends through smtp.gmail.com (or any SMTP server) with app passwords.
type SMTPTransport struct {
	Host string
	Port int
	Dial Dialer
	// StartTLSAvailable is false when the connection cannot be upgraded in place
	// (some socket implementations); then the transport requires port 465.
	StartTLSAvailable bool
}

type plainAuth struct{ user, pass string }

func (a plainAuth) Start(*smtp.ServerInfo) (string, []byte, error) {
	return "PLAIN", []byte("\x00" + a.user + "\x00" + a.pass), nil
}
func (a plainAuth) Next([]byte, bool) ([]byte, error) { return nil, nil }

// Send delivers one message.
func (t *SMTPTransport) Send(ctx context.Context, cred SenderCredential, msg Message) error {
	if cred.AppPassword == "" {
		return fmt.Errorf("%w: no app password configured for %s", ErrAuth, cred.Email)
	}
	implicit := t.Port == 465
	conn, err := t.Dial(ctx, fmt.Sprintf("%s:%d", t.Host, t.Port), implicit)
	if err != nil {
		return fmt.Errorf("dial: %w", err)
	}
	_ = conn.SetDeadline(time.Now().Add(30 * time.Second))
	c, err := smtp.NewClient(conn, t.Host)
	if err != nil {
		conn.Close()
		return fmt.Errorf("smtp hello: %w", err)
	}
	defer c.Close()
	if !implicit {
		if ok, _ := c.Extension("STARTTLS"); !ok || !t.StartTLSAvailable {
			return errors.New("server or runtime does not support STARTTLS; use port 465")
		}
		if err := c.StartTLS(&tls.Config{ServerName: t.Host, MinVersion: tls.VersionTLS12}); err != nil {
			return fmt.Errorf("starttls: %w", err)
		}
	}
	if err := c.Auth(plainAuth{cred.Email, cred.AppPassword}); err != nil {
		if strings.Contains(err.Error(), "535") || strings.Contains(err.Error(), "534") {
			return fmt.Errorf("%w: %v", ErrAuth, err)
		}
		return fmt.Errorf("auth: %w", err)
	}
	if err := c.Mail(cred.Email); err != nil {
		return err
	}
	if err := c.Rcpt(msg.To); err != nil {
		return err
	}
	w, err := c.Data()
	if err != nil {
		return err
	}
	from := mime.QEncoding.Encode("utf-8", msg.FromName) + " <" + cred.Email + ">"
	headers := "From: " + from + "\r\nTo: " + msg.To + "\r\nSubject: " + mime.QEncoding.Encode("utf-8", msg.Subject) +
		"\r\nMIME-Version: 1.0\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: 8bit\r\nDate: " +
		time.Now().UTC().Format(time.RFC1123Z) + "\r\n\r\n"
	body := strings.ReplaceAll(strings.ReplaceAll(msg.Body, "\r\n", "\n"), "\n", "\r\n")
	if _, err := w.Write([]byte(headers + body)); err != nil {
		return err
	}
	if err := w.Close(); err != nil {
		return err
	}
	return c.Quit()
}
