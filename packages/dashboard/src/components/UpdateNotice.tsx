import { useEffect, useState } from "react";
import { RotateCw } from "lucide-react";
import { fetchHealth } from "@/api/client.js";
import { watchForUpdate } from "@/lib/update-check.js";

/** In the top bar once the server was updated. Never reloads by itself: someone may be in the middle of something. */
export function UpdateNotice() {
  const [updated, setUpdated] = useState(false);
  useEffect(() => watchForUpdate({
    loaded: () => (window as { __VONZIO_VERSION?: string }).__VONZIO_VERSION,
    fetchVersion: () => fetchHealth().then((h) => h.version),
    onUpdate: () => setUpdated(true),
  }), []);

  return (
    <>
      <span role="status" className="sr-only">{updated ? "vonzio was updated. Reload the page to use the new version." : ""}</span>
      {updated && (
        <button type="button" className="vz-topbar__update" aria-label="vonzio was updated. Reload" onClick={() => window.location.reload()}>
          <RotateCw size={13} aria-hidden="true" />
          <span className="vz-topbar__update-text">vonzio was updated ·</span>
          <strong>Reload</strong>
        </button>
      )}
    </>
  );
}
