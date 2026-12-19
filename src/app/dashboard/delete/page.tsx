import Link from "next/link";
import { requireActor } from "@/lib/auth";
import { getDeletionState, type DeletionPreview } from "@/lib/account-deletion";
import { DeleteAccountForm } from "@/components/delete-account-form";
import { errorMessage, uuid } from "@/lib/validation";

export const dynamic = "force-dynamic";

export default async function DeleteAccountPage({ searchParams }: {
  searchParams: Promise<{ staff?: string; company?: string }>;
}) {
  const { actor, supabase } = await requireActor(["company_admin", "platform_admin"]);
  const params = await searchParams;
  const company = actor.role === "platform_admin";
  const back = company ? "/dashboard?tab=companies" : "/dashboard/team?tab=members";
  let preview: DeletionPreview | null = null;
  let failure: string | null = null;
  try {
    if (!await getDeletionState(supabase)) throw new Error("unavailable");
    const { data, error } = await supabase.rpc("preview_account_deletion", {
      p_kind: company ? "company" : "staff",
      p_target: uuid((company ? params.company : params.staff) ?? null, "account"),
    });
    if (error) throw error;
    preview = data as DeletionPreview;
  } catch (error) {
    failure = errorMessage(error, "Account deletion is unavailable. Ask the project owner to check the database update, or return to the dashboard.");
  }
  return <main className="deletion-page card stack">
    <Link href={back}>← Back to {company ? "companies" : "team"}</Link>
    <h1>{company ? "Delete company and team" : "Delete staff account"}</h1>
    {failure && <p className="banner error" role="alert">{failure}</p>}
    {preview && <>
      <h2>{preview.label}</h2>
      {preview.completed ? <p>This deletion is complete.</p> : <>
        <p className="banner warn">{company ? "This permanently deletes the company and every account listed below, including all company admins. " : "This permanently deletes this person’s sign-in account. "}Access is blocked as soon as deletion starts. This cannot be undone.</p>
        <p>Financial records and activity history are retained for reconciliation. Deleted accounts cannot sign in or be reactivated.</p>
        {preview.request_id && <p role="status">Deletion has started. Continue to finish any remaining accounts.</p>}
        <h3>{preview.members.length} account{preview.members.length === 1 ? "" : "s"} included</h3>
        <div className="tablewrap"><table className="table"><thead><tr><th>Name</th><th>Email</th><th>Role</th><th>Status</th></tr></thead><tbody>
          {preview.members.map(member => <tr key={member.id}><td>{member.full_name}</td><td>{member.email}</td><td>{member.role.replaceAll("_", " ")}</td><td>{member.completed ? "Deleted" : "Will be deleted"}</td></tr>)}
        </tbody></table></div>
        <DeleteAccountForm preview={preview} />
      </>}
    </>}
  </main>;
}
