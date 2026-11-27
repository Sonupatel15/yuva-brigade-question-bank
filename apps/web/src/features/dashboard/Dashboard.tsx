import { Icon } from "../../components/icons";
import { Badge, PageHead, StatusBadge } from "../../components/ui";
import { useAuth } from "../../lib/auth";
import { fmtDate } from "../../lib/format";
import { useApi } from "../../lib/hooks";
import { Link } from "../../lib/router";
import type { Page, Paper, Question, Room, Settings } from "../../lib/types";

export function Dashboard(): JSX.Element {
  const { user, can } = useAuth();
  const mcq = useApi<Page<Question>>("/questions?type=mcq&limit=1");
  const desc = useApi<Page<Question>>("/questions?type=descriptive&limit=1");
  const papers = useApi<Page<Paper>>("/papers?limit=5");
  const rooms = useApi<Page<Room>>("/rooms?limit=5");
  const settings = useApi<Settings>(can("settings.manage") ? "/settings" : null);
  const st = settings.data;
  return (
    <>
      <PageHead
        title={`Welcome, ${user?.fullName.split(" ")[0] ?? ""}`}
        actions={
          <>
            <Link className="btn" to="/imports/new">
              <Icon name="upload" size={18} /> Import Excel
            </Link>
            <Link className="btn primary" to="/papers/new">
              <Icon name="plus" size={18} /> New question paper
            </Link>
          </>
        }
      />
      {st && !st.passwordHashingEnabled && st.appEnv !== "local" ? (
        <div className="alert warn">
          <strong>Password hashing is off.</strong> Passwords are stored as readable text. Turn on PASSWORD_HASHING_ENABLED and run <span className="mono">qpctl passwords migrate</span> before real students use the system.
        </div>
      ) : null}
      {st?.writeWarning ? (
        <div className="alert warn">
          Database writes today: {st.writesToday.toLocaleString()} of {st.writeLimit.toLocaleString()} on the free plan (70% warning). Consider Workers Paid if this happens regularly.
        </div>
      ) : null}
      <div className="grid cols-4" style={{ marginBottom: 16 }}>
        <div className="stat">
          <div className="n">{mcq.data?.total ?? "-"}</div>
          <div className="l">MCQs in the bank</div>
        </div>
        <div className="stat">
          <div className="n">{desc.data?.total ?? "-"}</div>
          <div className="l">Descriptive questions</div>
        </div>
        <div className="stat">
          <div className="n">{papers.data?.items.length ?? "-"}</div>
          <div className="l">Recent papers</div>
        </div>
        <div className="stat">
          <div className="n">{rooms.data?.items.filter((r) => r.status === "open").length ?? "-"}</div>
          <div className="l">Sessions open now</div>
        </div>
      </div>
      <div className="grid cols-2">
        <section className="card">
          <div className="row between">
            <h2>Recent question papers</h2>
            <Link to="/papers">View all</Link>
          </div>
          {papers.data?.items.length ? (
            <ul style={{ listStyle: "none", padding: 0, margin: 0 }}>
              {papers.data.items.map((p) => (
                <li key={p.id} style={{ padding: "10px 0", borderBottom: "1px solid var(--border)" }}>
                  <div className="row between">
                    <Link to={`/papers/${p.id}`}>
                      <strong>{p.title}</strong>
                    </Link>
                    <StatusBadge status={p.status} />
                  </div>
                  <div className="small muted">
                    <span className="mono">{p.publicId}</span> &middot; {p.mcqCount} MCQ, {p.descriptiveCount} descriptive &middot; {fmtDate(p.createdAt)}
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted">No papers yet. Create your first paper from the question bank.</p>
          )}
        </section>
        <section className="card">
          <div className="row between">
            <h2>Online sessions</h2>
            <Link to="/sessions">View all</Link>
          </div>
          {rooms.data?.items.length ? (
            <ul style={{ listStyle: "none", padding: 0, margin: 0 }}>
              {rooms.data.items.map((r) => (
                <li key={r.id} style={{ padding: "10px 0", borderBottom: "1px solid var(--border)" }}>
                  <div className="row between">
                    <Link to={`/sessions/${r.id}`}>
                      <strong>{r.title}</strong>
                    </Link>
                    <StatusBadge status={r.status} />
                  </div>
                  <div className="small muted">
                    Code <span className="mono">{r.code}</span> &middot; {r.counts.joined} joined, {r.counts.submitted} submitted
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted">No sessions yet. Create one from a kept paper.</p>
          )}
        </section>
      </div>
      <section className="card">
        <h2>Quick links</h2>
        <div className="row">
          <Link className="btn" to="/questions?untagged=1">
            Untagged (Others) <Badge tone="gray">tag them</Badge>
          </Link>
          <Link className="btn" to="/questions/deleted">
            Recycle bin
          </Link>
          <Link className="btn" to="/test-data">
            Test data
          </Link>
          <a className="btn" href="/templates/question_bank_template.xlsx" download>
            <Icon name="download" size={18} /> Excel template
          </a>
        </div>
      </section>
    </>
  );
}
