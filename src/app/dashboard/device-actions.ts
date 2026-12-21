"use server";

import { revalidatePath } from "next/cache";
import { requireActor } from "@/lib/auth";
import { createAdminClient } from "@/lib/supabase/admin";
import { errorMessage, required, uuid } from "@/lib/validation";

export async function renameDevice(form: FormData): Promise<{ error: string | null }> {
  const { actor } = await requireActor(["company_admin"]);
  if (!actor.company_id) return { error: "Your account has no company assigned." };
  try {
    const id = uuid(form.get("device_id"), "device");
    const name = required(form.get("name"), "Device name", 80);
    // Device writes use the server client only after verified admin authorization.
    // Always constrain the update to the admin's own company.
    const { data, error } = await createAdminClient().from("devices")
      .update({ name }).eq("id", id).eq("company_id", actor.company_id)
      .select("id").maybeSingle();
    if (error?.code === "23505") return { error: "A device with this name already exists." };
    if (error) throw error;
    if (!data) return { error: "Device not found. Refresh the page and try again." };
  } catch (error) {
    return { error: errorMessage(error, "We couldn’t rename this device. Please try again.") };
  }
  revalidatePath("/dashboard", "layout");
  return { error: null };
}
