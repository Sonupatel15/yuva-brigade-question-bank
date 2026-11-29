"use client";

import { Icon } from "../../components/icons";
import { useAuth } from "../../lib/auth";
import { Link } from "../../lib/router";

export default function Home(): JSX.Element {
  const { user, can } = useAuth();
  const workspace = can("papers.create") ? "/dashboard" : "/my-tests";
  return (
    <div className="event-home">
      <a className="skip-link" href="#event-main">Skip to content</a>
      <header className="event-header event-frame">
        <Link className="event-brand" to="/">
          Yuva Brigade
        </Link>
        <nav className="event-nav" aria-label="Public navigation">
          <Link className="btn" to={user ? workspace : "/login"}>{user ? "Open workspace" : "Log in"}</Link>
        </nav>
      </header>
      <main id="event-main">
        <section className="event-hero event-frame" aria-labelledby="event-title">
          <div className="event-intro">
            <h1 id="event-title">Vande Mataram<br />Rathayatra</h1>
            <p>Explore the story of Vande Mataram and take part in the Yuva Brigade online test.</p>
            <Link className="btn primary event-join" to="/join"><Icon name="play" /> <span>Join a test<small>Have a session code? Start here.</small></span></Link>
            {!user ? (
              <nav className="event-roles" aria-label="Account login">
                <Link className="btn" to="/login?role=student"><span className="nav-symbol"><Icon name="user" /></span>Student login</Link>
                <Link className="btn" to="/login?role=admin"><span className="nav-symbol"><Icon name="settings" /></span>Admin &amp; staff login</Link>
              </nav>
            ) : null}
          </div>
        </section>
      </main>
      <footer className="event-frame event-footer">Yuva Brigade · Vande Mataram Rathayatra</footer>
    </div>
  );
}
