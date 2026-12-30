"use client";

import { lazy, Suspense, useEffect, type ReactNode } from "react";
import { Loading } from "../components/ui";
import { useAuth } from "../lib/auth";
import { matchPath, navigate, useLocation } from "../lib/router";
import { Layout } from "./Layout";

const pages = {
  Login: lazy(() => import("../features/auth/AuthPages").then((m) => ({ default: m.LoginPage }))),
  Register: lazy(() => import("../features/auth/AuthPages").then((m) => ({ default: m.RegisterPage }))),
  VerifyEmail: lazy(() => import("../features/auth/AuthPages").then((m) => ({ default: m.VerifyEmailPage }))),
  Forgot: lazy(() => import("../features/auth/AuthPages").then((m) => ({ default: m.ForgotPasswordPage }))),
  Reset: lazy(() => import("../features/auth/AuthPages").then((m) => ({ default: m.ResetPasswordPage }))),
  Invite: lazy(() => import("../features/auth/AuthPages").then((m) => ({ default: m.AcceptInvitePage }))),
  ChangePassword: lazy(() => import("../features/auth/AuthPages").then((m) => ({ default: m.ChangePasswordPage }))),
  Account: lazy(() => import("../features/auth/AuthPages").then((m) => ({ default: m.AccountPage }))),
  Dashboard: lazy(() => import("../features/dashboard/Dashboard").then((m) => ({ default: m.Dashboard }))),
  Questions: lazy(() => import("../features/questions/QuestionList").then((m) => ({ default: m.QuestionList }))),
  QuestionView: lazy(() => import("../features/questions/QuestionView").then((m) => ({ default: m.QuestionView }))),
  QuestionEditor: lazy(() => import("../features/questions/QuestionEditor").then((m) => ({ default: m.QuestionEditorPage }))),
  RecycleBin: lazy(() => import("../features/questions/RecycleBin").then((m) => ({ default: m.RecycleBin }))),
  Imports: lazy(() => import("../features/imports/Imports").then((m) => ({ default: m.ImportList }))),
  ImportNew: lazy(() => import("../features/imports/Imports").then((m) => ({ default: m.ImportWizard }))),
  ImportDetail: lazy(() => import("../features/imports/Imports").then((m) => ({ default: m.ImportDetail }))),
  Papers: lazy(() => import("../features/papers/PaperLibrary").then((m) => ({ default: m.PaperLibrary }))),
  PaperNew: lazy(() => import("../features/papers/PaperWizard").then((m) => ({ default: m.PaperWizard }))),
  PaperDetail: lazy(() => import("../features/papers/PaperDetail").then((m) => ({ default: m.PaperDetail }))),
  PaperPrint: lazy(() => import("../features/exports/PrintView").then((m) => ({ default: m.PrintView }))),
  Sessions: lazy(() => import("../features/sessions/Sessions").then((m) => ({ default: m.SessionList }))),
  SessionNew: lazy(() => import("../features/sessions/Sessions").then((m) => ({ default: m.SessionForm }))),
  SessionDetail: lazy(() => import("../features/sessions/Sessions").then((m) => ({ default: m.SessionDetail }))),
  Grading: lazy(() => import("../features/sessions/Grading").then((m) => ({ default: m.Grading }))),
  Results: lazy(() => import("../features/sessions/Results").then((m) => ({ default: m.Results }))),
  Join: lazy(() => import("../features/student/Join").then((m) => ({ default: m.JoinPage }))),
  Player: lazy(() => import("../features/student/Player").then((m) => ({ default: m.Player }))),
  MyTests: lazy(() => import("../features/student/MyTests").then((m) => ({ default: m.MyTests }))),
  Users: lazy(() => import("../features/admin/Users").then((m) => ({ default: m.Users }))),
  Templates: lazy(() => import("../features/admin/Templates").then((m) => ({ default: m.Templates }))),
  Settings: lazy(() => import("../features/admin/Settings").then((m) => ({ default: m.SettingsPage }))),
  MailSenders: lazy(() => import("../features/admin/Settings").then((m) => ({ default: m.MailSenders }))),
  Audit: lazy(() => import("../features/admin/Audit").then((m) => ({ default: m.Audit }))),
};

type Kind = "public" | "app" | "bare" | "player";

interface Route {
  path: string;
  kind: Kind;
  perm?: string;
  render: (p: Record<string, string>) => ReactNode;
}

const routes: Route[] = [
  { path: "/login", kind: "public", render: () => <pages.Login /> },
  { path: "/register", kind: "public", render: () => <pages.Register /> },
  { path: "/verify-email", kind: "public", render: () => <pages.VerifyEmail /> },
  { path: "/forgot-password", kind: "public", render: () => <pages.Forgot /> },
  { path: "/reset-password", kind: "public", render: () => <pages.Reset /> },
  { path: "/accept-invite", kind: "public", render: () => <pages.Invite /> },
  { path: "/join", kind: "public", render: () => <pages.Join /> },
  { path: "/join/:code", kind: "public", render: (p) => <pages.Join key={p.code} code={p.code} /> },
  { path: "/test/:attemptId", kind: "player", render: (p) => <pages.Player key={p.attemptId} attemptId={p.attemptId} /> },
  { path: "/change-password", kind: "bare", render: () => <pages.ChangePassword /> },
  { path: "/account", kind: "app", render: () => <pages.Account /> },
  { path: "/dashboard", kind: "app", perm: "papers.create", render: () => <pages.Dashboard /> },
  { path: "/questions", kind: "app", perm: "questions.view", render: () => <pages.Questions /> },
  { path: "/questions/new", kind: "app", perm: "questions.edit", render: () => <pages.QuestionEditor /> },
  { path: "/questions/deleted", kind: "app", perm: "questions.view", render: () => <pages.RecycleBin /> },
  { path: "/questions/:id", kind: "app", perm: "questions.view", render: (p) => <pages.QuestionView id={p.id} /> },
  { path: "/questions/:id/edit", kind: "app", perm: "questions.edit", render: (p) => <pages.QuestionEditor id={p.id} /> },
  { path: "/imports", kind: "app", perm: "questions.edit", render: () => <pages.Imports /> },
  { path: "/imports/new", kind: "app", perm: "questions.edit", render: () => <pages.ImportNew /> },
  { path: "/imports/:id", kind: "app", perm: "questions.edit", render: (p) => <pages.ImportDetail id={p.id} /> },
  { path: "/papers", kind: "app", perm: "papers.create", render: () => <pages.Papers /> },
  { path: "/papers/new", kind: "app", perm: "papers.create", render: () => <pages.PaperNew key="single" /> },
  { path: "/papers/new-sets", kind: "app", perm: "papers.create", render: () => <pages.PaperNew key="multi" multiSet /> },
  { path: "/papers/:id", kind: "app", perm: "papers.create", render: (p) => <pages.PaperDetail id={p.id} /> },
  { path: "/papers/:id/edit", kind: "app", perm: "papers.create", render: (p) => <pages.PaperDetail id={p.id} edit /> },
  { path: "/papers/:id/print", kind: "player", perm: "papers.create", render: (p) => <pages.PaperPrint id={p.id} /> },
  { path: "/sessions", kind: "app", perm: "papers.create", render: () => <pages.Sessions /> },
  { path: "/sessions/new", kind: "app", perm: "papers.create", render: () => <pages.SessionNew /> },
  { path: "/sessions/:id", kind: "app", perm: "papers.create", render: (p) => <pages.SessionDetail id={p.id} /> },
  { path: "/sessions/:id/edit", kind: "app", perm: "papers.create", render: (p) => <pages.SessionNew id={p.id} /> },
  { path: "/sessions/:id/monitor", kind: "app", perm: "papers.create", render: (p) => <pages.SessionDetail id={p.id} monitor /> },
  { path: "/sessions/:id/grading", kind: "app", perm: "papers.create", render: (p) => <pages.Grading id={p.id} /> },
  { path: "/sessions/:id/results", kind: "app", perm: "papers.create", render: (p) => <pages.Results id={p.id} /> },
  { path: "/my-tests", kind: "app", perm: "tests.take", render: () => <pages.MyTests /> },
  { path: "/admin/users", kind: "app", perm: "users.manage", render: () => <pages.Users /> },
  { path: "/admin/templates", kind: "app", perm: "templates.view", render: () => <pages.Templates /> },
  { path: "/admin/settings", kind: "app", perm: "settings.manage", render: () => <pages.Settings /> },
  { path: "/admin/mail-senders", kind: "app", perm: "settings.manage", render: () => <pages.MailSenders /> },
  { path: "/admin/audit", kind: "app", perm: "audit.view", render: () => <pages.Audit /> },
];

function resolve(path: string): { route: Route; params: Record<string, string> } | null {
  for (const r of routes) {
    const p = matchPath(r.path, path);
    if (p) return { route: r, params: p };
  }
  return null;
}

function Redirect({ to }: { to: string }): JSX.Element {
  useEffect(() => navigate(to, { replace: true }), [to]);
  return <Loading />;
}

export function App(): JSX.Element {
  const { user, loading, can } = useAuth();
  const { path } = useLocation();
  if (loading) return <Loading label="Starting" />;
  const found = resolve(path);
  if (!found) {
    return (
      <div className="auth-wrap">
        <div className="auth-card">
          <h1>Page not found</h1>
          <p className="muted">The page you are looking for does not exist.</p>
          <a className="btn primary" href="/">
            Go home
          </a>
        </div>
      </div>
    );
  }
  const { route, params } = found;
  const content = <Suspense fallback={<Loading />}>{route.render(params)}</Suspense>;
  if (route.kind === "public") return content;
  if (route.kind === "player" && path.startsWith("/test/")) return content; // guests use their attempt cookie
  if (!user) return <Redirect to={`/login?next=${encodeURIComponent(path + window.location.search)}`} />;
  if (user.mustChangePassword && path !== "/change-password") return <Redirect to="/change-password" />;
  if (route.kind === "bare" || route.kind === "player") return content;
  if (route.perm && !can(route.perm)) {
    if (user.role === "student" && path !== "/my-tests") return <Redirect to="/my-tests" />;
    if (path === "/dashboard") return <Redirect to={can("tests.take") ? "/my-tests" : "/account"} />;
    return (
      <Layout>
        <div className="alert error">You do not have permission to open this page.</div>
      </Layout>
    );
  }
  return <Layout>{content}</Layout>;
}
