"use server";

import { revalidatePath } from "next/cache";
import { requireActor } from "@/lib/auth";
import { vodaRoutingError } from "@/lib/voda-routing";
import { amount, date, errorMessage, InputError, required, uuid } from "@/lib/validation";

export type VodaSaveState = { error?: string; success?: string };

export async function saveAdminVodaSent(_previous: VodaSaveState, form: FormData): Promise<VodaSaveState> {
  try {
    const { supabase } = await requireActor(["company_admin"]);
    const period = required(form.get("period"), "Shift", 20);
    if (period !== "morning" && period !== "night") throw new InputError("Choose Morning or Night shift.");
    const result = await supabase.rpc("admin_set_voda_sent", {
      p_device: uuid(form.get("device_id"), "device"),
      p_period: period,
      p_date: date(form.get("business_date")),
      p_type: uuid(form.get("balance_type_id"), "money type"),
      p_amount: amount(form.get("amount"), true),
      p_expected: amount(form.get("expected_amount"), true),
    });
    if (result.error) throw vodaRoutingError(result.error, true);
  } catch (error) {
    return { error: errorMessage(error) };
  }
  try { revalidatePath("/dashboard", "layout"); }
  catch (error) { console.error("Voda saved but dashboard refresh failed", error); }
  return { success: "Voda amount saved." };
}
