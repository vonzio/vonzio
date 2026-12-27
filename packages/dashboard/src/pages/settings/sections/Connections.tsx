import { useEffect, useState } from "react";
import { Info, Pencil } from "lucide-react";
import { providerInfoByProvider, type ProfileProvider } from "@vonzio/shared";
import { updateAnthropicKey } from "../../../api/admin.js";
import { updateUserAnthropicKey, validateUserAnthropicKey, type UserAnthropicKey } from "../../../api/client.js";
import { Badge, Button, Checkbox, Field, Input, Modal } from "../../../brand/components.js";
import { ConnectionList } from "../../../components/connections/ConnectionList.js";
import { useUser } from "../../../contexts/UserContext.js";
import { authClient } from "../../../lib/auth-client.js";
import { providerName } from "../../../lib/connections.js";
import { SubLabel } from "./_shared.js";

/** SaaS only: a key of the organization, managed in its own settings. */
const isTeamKey = (k: UserAnthropicKey & { org_id?: string | null }) => Boolean(k.org_id) && !k.user_id;

/** Settings → Connections: the list, plus editing and sharing a connection. */
export function ConnectionsSection() {
  const me = useUser();
  const isAdmin = me.role === "admin";
  const [refresh, setRefresh] = useState(0);
  const [editing, setEditing] = useState<UserAnthropicKey | null>(null);
  const [info, setInfo] = useState<UserAnthropicKey | null>(null);
  const [users, setUsers] = useState<Array<{ id: string; name: string; email: string }>>([]);
  const nameOf = (id?: string | null) => users.find((u) => u.id === id)?.name;

  useEffect(() => {
    if (!isAdmin) return;
    authClient.admin.listUsers({ query: { limit: 100 } })
      .then((res) => { if (res.data?.users) setUsers(res.data.users as typeof users); })
      .catch(() => { /* names are a nicety: the list works without them */ });
  }, [isAdmin]);

  const canEdit = (k: UserAnthropicKey) => !isTeamKey(k) && (isAdmin || k.user_id === me.id);
  const badge = (k: UserAnthropicKey) => {
    if (isTeamKey(k)) return <Badge tone="accent">Team</Badge>;
    if (k.user_id !== me.id) return <Badge>{isAdmin && nameOf(k.user_id) ? nameOf(k.user_id) : "Shared"}</Badge>;
    const n = isAdmin ? k.allowed_user_ids?.length ?? 0 : 0;
    return n > 0 ? <Badge>Shared with {n}</Badge> : null;
  };

  return (
    <div style={{ maxWidth: 640 }}>
      <ConnectionList
        refresh={refresh}
        badge={badge}
        canRemove={canEdit}
        rowActions={(k) => canEdit(k)
          ? <button type="button" className="cx-icon" aria-label={`Edit ${k.name}`} onClick={() => setEditing(k)}><Pencil size={16} aria-hidden="true" /></button>
          : <button type="button" className="cx-icon" aria-label={`About ${k.name}`} onClick={() => setInfo(k)}><Info size={17} aria-hidden="true" /></button>}
      />
      {editing && (
        <EditConnection
          key={editing.id}
          connection={editing}
          isAdmin={isAdmin}
          owner={nameOf(editing.user_id)}
          users={users.filter((u) => u.id !== editing.user_id)}
          onClose={() => setEditing(null)}
          onSaved={() => { setEditing(null); setRefresh((n) => n + 1); }}
        />
      )}
      <Modal open={!!info} onClose={() => setInfo(null)} title={info?.name ?? ""} footer={<Button size="sm" onClick={() => setInfo(null)}>Close</Button>}>
        {info && (
          <div style={{ display: "flex", flexDirection: "column", gap: 12, fontSize: 14, lineHeight: 1.5 }}>
            <div><SubLabel>Provider</SubLabel>{providerName(info)}</div>
            <div style={{ color: "var(--vz-muted)" }}>
              {isTeamKey(info)
                ? <>This one belongs to your organization and is changed in <strong>Settings → Organization → Credentials</strong>. Your agents can use it as it is.</>
                : <>Someone shared this one with you. Your agents can use it, but only its owner can change or remove it.</>}
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}

function EditConnection({ connection, isAdmin, owner, users, onClose, onSaved }: {
  connection: UserAnthropicKey;
  isAdmin: boolean;
  owner?: string;
  users: Array<{ id: string; name: string; email: string }>;
  onClose: () => void;
  onSaved: () => void;
}) {
  const meta = providerInfoByProvider(connection.provider as ProfileProvider);
  const [name, setName] = useState(connection.name);
  const [secret, setSecret] = useState("");
  const [address, setAddress] = useState(connection.base_url ?? "");
  const [sharedWith, setSharedWith] = useState<string[]>(connection.allowed_user_ids ?? []);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [tested, setTested] = useState<{ valid: boolean; error?: string } | null>(null);
  const hasAddress = connection.provider === "openai";

  // Without http(s):// it stays what it was: a server at home rarely has https.
  const typed = address.trim();
  const base_url = typed && !/^https?:\/\//i.test(typed) && /^http:/i.test(connection.base_url ?? "") ? `http://${typed}` : typed || null;

  const run = async (work: () => Promise<void>) => {
    setBusy(true); setError(""); setTested(null);
    try { await work(); } catch (e) { setError(e instanceof Error ? e.message : "This could not be saved."); } finally { setBusy(false); }
  };
  const test = () => run(async () => {
    setTested(await validateUserAnthropicKey({
      id: connection.id, provider: connection.provider, api_key: secret.trim() || undefined,
      ...(hasAddress ? { base_url } : {}),
    }));
  });
  const save = () => run(async () => {
    const body = {
      name: name.trim() || connection.name,
      ...(secret.trim() ? { api_key: secret.trim() } : {}),
      ...(hasAddress ? { base_url } : {}),
      ...(isAdmin ? { allowed_user_ids: sharedWith } : {}),
    };
    if (isAdmin) await updateAnthropicKey(connection.id, body); else await updateUserAnthropicKey(connection.id, body);
    window.dispatchEvent(new Event("vonzio:profiles:changed"));
    onSaved();
  });

  return (
    <Modal
      open onClose={onClose} dismissable={false} title={`Edit ${connection.name}`}
      footer={<>
        <Button variant="ghost" size="sm" onClick={onClose}>Cancel</Button>
        <Button size="sm" onClick={() => void save()} disabled={busy}>Save</Button>
      </>}
    >
      <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
        <Field label="Name"><Input value={name} onChange={(e) => setName(e.target.value)} /></Field>
        <div><SubLabel>Provider</SubLabel>{providerName(connection)}</div>
        {hasAddress && (
          <Field label="Address" hint="Leave blank for OpenAI."><Input value={address} onChange={(e) => setAddress(e.target.value)} placeholder="https://api.openai.com/v1" autoComplete="off" /></Field>
        )}
        {!meta.oauthLogin && (
          <Field label={connection.provider === "claude_subscription" ? "Claude token" : "API key"} hint="Leave blank to keep the current one.">
            <Input type="password" value={secret} onChange={(e) => setSecret(e.target.value)} placeholder="••••••••" autoComplete="off" />
          </Field>
        )}
        <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          <Button variant="ghost" size="sm" onClick={() => void test()} disabled={busy}>Test connection</Button>
          {tested && <span role="status" style={{ fontSize: 13, color: tested.valid ? "var(--vz-ok, #2faa6a)" : "var(--vz-fail)" }}>{tested.valid ? "It works." : tested.error ?? "It doesn't work."}</span>}
        </div>
        {isAdmin && owner && <div><SubLabel>Owner</SubLabel>{owner}</div>}
        {isAdmin && users.length > 0 && (
          <div>
            <SubLabel>Share with</SubLabel>
            <div style={{ border: "1px solid var(--vz-border)", borderRadius: "var(--vz-radius-md)", maxHeight: 200, overflowY: "auto", background: "var(--vz-mute)" }}>
              {users.map((u) => (
                <Checkbox key={u.id} checked={sharedWith.includes(u.id)} onChange={(on) => setSharedWith((all) => on ? [...all, u.id] : all.filter((id) => id !== u.id))}>
                  <span style={{ display: "inline-flex", alignItems: "baseline", gap: 8 }}>
                    <span style={{ fontWeight: 500 }}>{u.name}</span>
                    <span style={{ fontSize: 12, color: "var(--vz-muted)" }}>{u.email}</span>
                  </span>
                </Checkbox>
              ))}
            </div>
          </div>
        )}
        {error && <div role="alert" style={{ fontSize: 13, color: "var(--vz-fail)" }}>{error}</div>}
      </div>
    </Modal>
  );
}
