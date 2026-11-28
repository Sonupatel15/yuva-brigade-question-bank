import type { ReactNode } from "react";
import { Icon, Logo, type IconName } from "../components/icons";
import { Button, useUi } from "../components/ui";
import { useAuth } from "../lib/auth";
import { Link, useLocation } from "../lib/router";

interface NavItem {
  to: string;
  label: string;
  icon: IconName;
  perm?: string;
  match?: string;
}

const groups: Array<{ label: string; items: NavItem[] }> = [
  {
    label: "Work",
    items: [
      { to: "/dashboard", label: "Dashboard", icon: "home", perm: "papers.create" },
      { to: "/questions", label: "Question bank", icon: "bank", perm: "questions.view" },
      { to: "/imports", label: "Excel import", icon: "upload", perm: "questions.edit" },
      { to: "/papers", label: "Question papers", icon: "paper", perm: "papers.create" },
      { to: "/sessions", label: "Online sessions", icon: "session", perm: "papers.create" },
    ],
  },
  {
    label: "Tests",
    items: [
      { to: "/join", label: "Join a test", icon: "play", perm: "tests.take" },
      { to: "/my-tests", label: "My tests", icon: "list", perm: "tests.take" },
    ],
  },
  {
    label: "Administration",
    items: [
      { to: "/admin/users", label: "Users", icon: "users", perm: "users.manage" },
      { to: "/admin/templates", label: "Templates", icon: "template", perm: "templates.view" },
      { to: "/admin/settings", label: "Settings", icon: "settings", perm: "settings.manage" },
      { to: "/admin/mail-senders", label: "Email senders", icon: "mail", perm: "settings.manage" },
      { to: "/admin/audit", label: "Audit log", icon: "audit", perm: "audit.view" },
    ],
  },
];

function isActive(path: string, to: string): boolean {
  return to === "/" ? path === "/" : path === to || path.startsWith(to + "/");
}

export function Layout({ children }: { children: ReactNode }): JSX.Element {
  const { user, can, logout } = useAuth();
  const { confirm } = useUi();
  const { path } = useLocation();
  const visible = groups.map((g) => ({ ...g, items: g.items.filter((i) => !i.perm || can(i.perm)) })).filter((g) => g.items.length > 0);
  return (
    <div className="shell">
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <nav className="sidebar" aria-label="Main">
        <div className="brand">
          <Logo />
          <span>Question Paper Platform</span>
        </div>
        {visible.map((g) => (
          <div className="nav-group" key={g.label}>
            <div className="label">{g.label}</div>
            {g.items.map((i) => (
              <Link key={i.to} to={i.to} className={`nav-link ${isActive(path, i.to) ? "active" : ""}`} aria-current={isActive(path, i.to) ? "page" : undefined} aria-label={i.label} title={i.label}>
                <span className="nav-symbol"><Icon name={i.icon} /></span>
                <span className="nav-label">{i.label}</span>
              </Link>
            ))}
          </div>
        ))}
      </nav>
      <div className="main">
        <header className="topbar">
          <div className="spacer" />
          <Link to="/account" className="btn ghost sm">
            <Icon name="user" size={18} />
            <span className="nowrap">{user?.fullName?.split(" ")[0]}</span>
          </Link>
          <Button variant="ghost" size="sm" icon="logout" onClick={async () => {
            if (await confirm({ title: "Log out?", message: "Do you want to log out of your account?", confirmLabel: "Log out" })) await logout();
          }}>
            <span className="sr-only">Log out</span>
          </Button>
        </header>
        <main id="main" className="content">
          {children}
        </main>
      </div>
    </div>
  );
}
