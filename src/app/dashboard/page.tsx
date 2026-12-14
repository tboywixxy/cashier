import { signOut } from "@/app/auth-actions";
import {
  AdminView,
  CashierView,
  ConfirmerView,
  PlatformEvents,
  PlatformView,
} from "./views";
import { Brand, Notice } from "@/components/ui";
import { requireActor } from "@/lib/auth";

export const dynamic = "force-dynamic";
export default async function Dashboard({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; success?: string; date?: string }>;
}) {
  const { supabase, actor } = await requireActor();
  const params = await searchParams;
  const title =
    actor.role === "platform_admin"
      ? "Platform overview"
      : actor.role === "company_admin"
        ? "Company dashboard"
        : actor.role === "confirmer"
          ? "Confirmer workspace"
          : "Your daily records";
  return (
    <main className="shell">
      <header className="topbar">
        <Brand />
        <div className="topright">
          <span className="identity">
            {actor.full_name} · {actor.role.replaceAll("_", " ")}
          </span>
          <form action={signOut}>
            <button className="btn secondary small">Sign out</button>
          </form>
        </div>
      </header>
      <div className="pagehead">
        <div>
          <h1>{title}</h1>
          <p className="muted" style={{ margin: 0 }}>
            {actor.role === "platform_admin"
              ? "Manage companies and subscriptions."
              : "Keep each day’s entries clear and traceable."}
          </p>
        </div>
      </div>
      <Notice error={params.error} success={params.success} />
      {actor.role === "platform_admin" ? (
        <>
          <PlatformView supabase={supabase} />
          <PlatformEvents supabase={supabase} />
        </>
      ) : actor.role === "company_admin" ? (
        <AdminView supabase={supabase} actor={actor} date={params.date} />
      ) : actor.role === "confirmer" ? (
        <ConfirmerView supabase={supabase} actor={actor} />
      ) : (
        <CashierView supabase={supabase} actor={actor} />
      )}
    </main>
  );
}
