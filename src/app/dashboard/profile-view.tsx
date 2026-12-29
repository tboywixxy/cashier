import { Badge, Field } from "@/components/ui";
import { SubmitButton } from "@/components/submit-button";
import { updateAdminProfile } from "@/app/actions";
import type { Actor } from "@/lib/auth";
import { displayTime } from "@/lib/format";
import { createClient } from "@/lib/supabase/server";

type Client = Awaited<ReturnType<typeof createClient>>;

const roleNames: Record<Actor["role"], string> = {
  platform_admin: "Platform admin",
  company_admin: "Admin",
  confirmer: "Confirmer",
  cashier: "Cashier",
  customer_care: "Customer Care",
};

export async function ProfileView({
  supabase,
  actor,
  companyName,
}: {
  supabase: Client;
  actor: Actor;
  companyName: string;
}) {
  const { data, error } = await supabase
    .from("profiles")
    .select("created_at,last_seen_at")
    .eq("id", actor.id)
    .single();
  if (error) throw error;

  const details = [
    { label: "Full name", value: actor.full_name },
    { label: "Email address", value: actor.email },
    { label: "Role", value: roleNames[actor.role] },
    { label: "Company", value: actor.company_id ? companyName : "Platform" },
    { label: "Account created", value: data?.created_at ? `${displayTime(data.created_at, "UTC")} UTC` : "—" },
    { label: "Last active", value: data?.last_seen_at ? `${displayTime(data.last_seen_at, "UTC")} UTC` : "No activity recorded yet" },
  ];

  return (
    <div className="grid">
      <section className="card span12 profile-card" aria-labelledby="profile-name">
        <div className="profile-heading">
          <span className="profile-avatar" aria-hidden="true">
            {actor.full_name.trim().charAt(0).toUpperCase()}
          </span>
          <div>
            <h3 id="profile-name">{actor.full_name}</h3>
            <p>{actor.email}</p>
          </div>
          <Badge tone={actor.active ? "good" : "neutral"}>
            {actor.active ? "Active" : "Inactive"}
          </Badge>
        </div>
        <dl className="profile-details">
          {details.map((detail) => (
            <div key={detail.label}>
              <dt>{detail.label}</dt>
              <dd>{detail.value}</dd>
            </div>
          ))}
        </dl>
        {(actor.role === "company_admin" || actor.role === "platform_admin") && (
          <form action={updateAdminProfile} className="profile-edit-form">
            <h4>Edit your profile</h4>
            <Field label="Full name" name="full_name" defaultValue={actor.full_name} required />
            <SubmitButton pendingLabel="Saving…">Save name</SubmitButton>
          </form>
        )}
      </section>
    </div>
  );
}
