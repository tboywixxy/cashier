import { Brand } from "@/components/ui";
export default function Loading() {
  return (
    <main className="shell">
      <div className="topbar">
        <Brand />
      </div>
      <div className="pagehead">
        <div>
          <h1>Loading records…</h1>
          <p className="muted">Fetching your company’s latest data.</p>
        </div>
      </div>
      <div className="grid">
        <div className="card span6" style={{ height: 220 }} />
        <div className="card span6" style={{ height: 220 }} />
      </div>
    </main>
  );
}
