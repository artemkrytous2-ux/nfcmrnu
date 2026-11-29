import { OwnerGate } from "@/components/owner-gate";
import { SiteShell } from "@/components/site-shell";

export default function AdminPage() {
  return (
    <div className="home min-h-dvh">
      <SiteShell bare>
        <OwnerGate />
      </SiteShell>
    </div>
  );
}
