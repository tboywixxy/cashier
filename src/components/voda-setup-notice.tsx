import { VODA_STAFF_SETUP_MESSAGE } from "@/lib/voda-routing";

export function VodaSetupNotice() {
  return <div className="banner error" role="alert">{VODA_STAFF_SETUP_MESSAGE}</div>;
}
