import { RenameDevice } from "@/components/rename-device";
import { createDevice } from "@/app/actions";
import { SubmitButton } from "@/components/submit-button";
import { Badge, Card, Empty } from "@/components/ui";
import type { Actor } from "@/lib/auth";
import type { createClient } from "@/lib/supabase/server";

type Client = Awaited<ReturnType<typeof createClient>>;
type Device = { id: string; name: string; active: boolean };

export async function SimpleShiftsView({ supabase, actor }: { supabase: Client; actor: Actor }) {
  const result = await supabase.from("devices").select("id,name,active").eq("company_id", actor.company_id).order("name");
  if (result.error) throw result.error;
  const devices = (result.data ?? []) as Device[];

  return <div className="grid simple-workspace">
    <div className="span12 shift-device-grid">{devices.map(device => <article className="shift-device-card" key={device.id}>
      <span className="shift-device-icon" aria-hidden="true">▣</span>
      <strong>{device.name}</strong>
      <Badge tone={device.active ? "good" : "warn"}>{device.active ? "Active" : "Inactive"}</Badge>
      <div className="device-card-actions"><RenameDevice device={device} /></div>
    </article>)}</div>
    {!devices.length && <Card title="Devices"><Empty text="No devices added yet." /></Card>}
    <Card title="Add device"><form action={createDevice} className="device-add-form">
      <input type="hidden" name="return_to" value="/dashboard/shifts" />
      <label htmlFor="new-device-name">Device name</label>
      <span className="date-action"><input id="new-device-name" name="name" type="text" required placeholder="Device 1" /><SubmitButton className="btn secondary" pendingLabel="Adding…">Add</SubmitButton></span>
    </form></Card>
  </div>;
}
