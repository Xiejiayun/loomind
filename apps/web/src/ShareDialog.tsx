import { useEffect, useRef, useState, type FormEvent } from "react";
import { Check, Copy, Crown, Link2, Mail, X } from "lucide-react";
import { getIntlLocale } from "@mindmap/core";
import {
  createDirectShare,
  createShare,
  listDirectShares,
  listShareMembers,
  listShares,
  publicLink,
  removeShareMember,
  revokeDirectShare,
  revokeShare,
  updateShareMemberRole,
  type CreatedShare,
  type DirectShareSummary,
  type ShareMember,
  type ShareSummary,
} from "./api.js";
import { transferWorkspaceOwnership } from "./collab-api.js";
import { ConfirmDialog } from "./ConfirmDialog.js";
import { getWebMessages, useI18n } from "./i18n.js";

export interface ShareTarget { type: "workspace" | "mindmap"; id: string; name: string }

function LinkField({ id, label, copyLabel, url }: { id: string; label: string; copyLabel: string; url: string }) {
  const { t } = useI18n();
  const input = useRef<HTMLInputElement>(null);
  const [status, setStatus] = useState<"idle" | "copied" | "manual">("idle");
  async function copy() {
    try { await navigator.clipboard.writeText(url); setStatus("copied"); }
    catch { input.current?.focus(); input.current?.select(); setStatus("manual"); }
  }
  return <div className="lm-created-link"><label htmlFor={id}>{label}</label>
    <div><input id={id} ref={input} readOnly value={url}/><button type="button" onClick={() => void copy()} aria-label={copyLabel}>{status === "copied" ? <Check size={17}/> : <Copy size={17}/>}</button></div>
    {status === "manual" && <p className="lm-form-error" role="status">{t.shareDialog.copyError}</p>}
  </div>;
}

function PublicLinkControls({ id }: { id: string }) {
  const { t } = useI18n();
  const [token, setToken] = useState<string | null>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [confirmDisable, setConfirmDisable] = useState(false);
  useEffect(() => {
    let active = true;
    setError("");
    void publicLink(id, "GET").then((value) => { if (active) setToken(value.token); }).catch((reason) => {
      if (active) setError(reason instanceof Error ? reason.message : t.shareDialog.listError);
    });
    return () => { active = false; };
  }, [id, attempt, t.shareDialog.listError]);
  async function performChange(method: "PUT" | "DELETE") {
    if (busy) return;
    setBusy(true);
    setError("");
    try { setToken((await publicLink(id, method)).token); }
    catch (reason) { setToken(undefined); setError(reason instanceof Error ? reason.message : t.shareDialog.listError); }
    finally { setBusy(false); }
  }
  function handleToggle() {
    if (busy || token === undefined) return;
    if (token) {
      setConfirmDisable(true);
      return;
    }
    void performChange("PUT");
  }
  return <section className="lm-public-link" aria-labelledby="lm-public-link-title">
    <h3 id="lm-public-link-title">{t.shareDialog.publicTitle}</h3><p className="lm-modal-description">{t.shareDialog.publicDesc}</p>
    {token && <LinkField key={token} id="lm-public-url" label={t.shareDialog.publicUrl} copyLabel={t.shareDialog.copyPublic} url={`${location.origin}/view/${id}#${token}`}/>}
    {error ? <><p className="lm-form-error" role="alert">{error}</p><button type="button" className="lm-secondary-button" onClick={() => setAttempt((value) => value + 1)}>{t.common.retry}</button></>
      : <button type="button" className="lm-secondary-button" disabled={busy || token === undefined} onClick={handleToggle}>{token ? t.shareDialog.disablePublic : t.shareDialog.enablePublic}</button>}
    <ConfirmDialog
      open={confirmDisable}
      eyebrow="PUBLIC LINK"
      title={t.shareDialog.disablePublicTitle}
      description={t.shareDialog.disableConfirm}
      confirmLabel={t.shareDialog.disablePublic}
      busyLabel={t.shareDialog.processing}
      onConfirm={() => performChange("DELETE")}
      onClose={() => setConfirmDisable(false)}
    />
  </section>;
}

export function ShareDialog({ target, onClose, onMemberCountChange, onShareActivity, onOwnershipTransferred }: {
  target: ShareTarget | null;
  onClose: () => void;
  onMemberCountChange?: (target: ShareTarget, count: number) => void;
  onShareActivity?: (target: ShareTarget, hasActiveShare: boolean) => void;
  onOwnershipTransferred?: (workspaceId: string, newOwnerEmail: string | null) => void;
}) {
  const { locale, t } = useI18n();
  const dialog = useRef<HTMLDialogElement>(null);
  const [role, setRole] = useState<"viewer" | "editor">("editor");
  const [inviteEmail, setInviteEmail] = useState("");
  const [directInvites, setDirectInvites] = useState<DirectShareSummary[]>([]);
  const [directNotice, setDirectNotice] = useState("");
  const [links, setLinks] = useState<ShareSummary[]>([]);
  const [members, setMembers] = useState<ShareMember[]>([]);
  const [created, setCreated] = useState<CreatedShare | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [confirmAction, setConfirmAction] = useState<
    | { kind: "revoke-direct"; invite: DirectShareSummary }
    | { kind: "revoke-link"; linkId: string }
    | { kind: "remove-member"; member: ShareMember }
    | { kind: "transfer-owner"; member: ShareMember }
    | null
  >(null);

  const targetType = target?.type;
  const targetId = target?.id;
  const targetName = target?.name;
  const onMemberCountChangeRef = useRef(onMemberCountChange);
  onMemberCountChangeRef.current = onMemberCountChange;
  const onShareActivityRef = useRef(onShareActivity);
  onShareActivityRef.current = onShareActivity;

  useEffect(() => {
    const node = dialog.current;
    if (!targetType || !targetId) {
      if (node?.open) node.close();
      return;
    }
    if (node && !node.open) node.showModal();
    let active = true;
    setCreated(null);
    setInviteEmail("");
    setDirectNotice("");
    setError("");
    setLinks([]);
    setMembers([]);
    setDirectInvites([]);
    void Promise.all([
      listShares(targetType, targetId),
      listShareMembers(targetType, targetId),
      listDirectShares(targetType, targetId),
    ])
      .then(([nextLinks, nextMembers, nextDirect]) => {
        if (active) {
          setLinks(nextLinks);
          setMembers(nextMembers);
          setDirectInvites(nextDirect);
          if (targetName !== undefined) {
            const targetObj = { type: targetType, id: targetId, name: targetName };
            onMemberCountChangeRef.current?.(targetObj, nextMembers.length);
            onShareActivityRef.current?.(targetObj, nextMembers.length > 0 || nextLinks.length > 0 || nextDirect.length > 0);
          }
        }
      })
      .catch((reason) => {
        if (active) setError(reason instanceof Error ? reason.message : getWebMessages().shareDialog.listError);
      });
    return () => { active = false; };
  }, [targetType, targetId, targetName]);

  async function sendDirectInvite(event: FormEvent) {
    event.preventDefault();
    if (!target || busy) return;
    const email = inviteEmail.trim();
    if (!email) return;
    setBusy(true);
    setError("");
    setDirectNotice("");
    try {
      const invite = await createDirectShare(target.type, target.id, email, role);
      setDirectInvites((current) => [invite, ...current.filter((item) => item.id !== invite.id)]);
      onShareActivityRef.current?.(target, true);
      setInviteEmail("");
      setDirectNotice(t.shareDialog.directSent(invite.email));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : t.shareDialog.directSendError);
    } finally { setBusy(false); }
  }

  async function performRevokeDirect(invite: DirectShareSummary) {
    setBusy(true);
    setError("");
    setDirectNotice("");
    try {
      await revokeDirectShare(invite.id);
      setDirectInvites((current) => current.filter((item) => item.id !== invite.id));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : t.shareDialog.directRevokeError);
      throw reason;
    } finally { setBusy(false); }
  }

  async function create() {
    if (!target || busy) return;
    setBusy(true);
    setError("");
    setDirectNotice("");
    try {
      const link = await createShare(target.type, target.id, role);
      setCreated(link);
      setLinks((current) => [link, ...current]);
      onShareActivityRef.current?.(target, true);
    } catch (reason) { setError(reason instanceof Error ? reason.message : t.shareDialog.createError); }
    finally { setBusy(false); }
  }

  async function performRevoke(id: string) {
    setBusy(true);
    setError("");
    try {
      await revokeShare(id);
      setLinks((current) => current.filter((link) => link.id !== id));
      if (created?.id === id) setCreated(null);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : t.shareDialog.revokeError);
      throw reason;
    } finally { setBusy(false); }
  }

  async function changeMemberRole(member: ShareMember, nextRole: "viewer" | "editor") {
    if (!target || busy || member.role === nextRole) return;
    setBusy(true);
    setError("");
    try {
      await updateShareMemberRole(target.type, target.id, member.subject, nextRole);
      setMembers((current) => current.map((item) => item.subject === member.subject ? { ...item, role: nextRole } : item));
    } catch (reason) { setError(reason instanceof Error ? reason.message : t.shareDialog.memberRoleError); }
    finally { setBusy(false); }
  }

  async function performRemoveMember(member: ShareMember) {
    if (!target) return;
    setBusy(true);
    setError("");
    try {
      await removeShareMember(target.type, target.id, member.subject);
      const next = members.filter((item) => item.subject !== member.subject);
      setMembers(next);
      onMemberCountChangeRef.current?.(target, next.length);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : t.shareDialog.memberRemoveError);
      throw reason;
    } finally { setBusy(false); }
  }

  async function performTransferOwnership(member: ShareMember) {
    if (!target || target.type !== "workspace") return;
    setBusy(true);
    setError("");
    setDirectNotice("");
    try {
      const result = await transferWorkspaceOwnership(target.id, member.subject);
      const label = result.newOwnerEmail || member.email || member.subject;
      setDirectNotice(t.shareDialog.transferOwnerSuccess(label));
      onOwnershipTransferred?.(target.id, result.newOwnerEmail ?? member.email ?? null);
      dialog.current?.close();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : t.shareDialog.transferOwnerError);
      throw reason;
    } finally { setBusy(false); }
  }

  return <dialog ref={dialog} className="lm-modal" aria-labelledby="lm-share-title" onClose={(event) => {
    if (event.target === event.currentTarget) onClose();
  }}>
    {target && <div className="lm-modal-inner">
      <div className="lm-modal-heading"><div><span className="lm-eyebrow">{t.shareDialog.eyebrow}</span><h2 id="lm-share-title">{target.type === "workspace" ? t.shareDialog.shareWorkspace : t.shareDialog.shareMap}</h2></div>
        <button type="button" className="lm-icon-button-sm" aria-label={t.common.close} onClick={() => dialog.current?.close()}><X size={15}/></button></div>
      {target.type === "mindmap" && <PublicLinkControls key={target.id} id={target.id}/>}
      <p className="lm-modal-description">{t.shareDialog.desc(target.name)}</p>
      <div className="lm-share-roles" role="group" aria-label={t.shareDialog.roleAria}>
        <button type="button" aria-pressed={role === "editor"} onClick={() => setRole("editor")}><strong>{t.common.canEdit}</strong><span>{t.shareDialog.editorDesc}</span></button>
        <button type="button" aria-pressed={role === "viewer"} onClick={() => setRole("viewer")}><strong>{t.common.canView}</strong><span>{t.shareDialog.viewerDesc}</span></button>
      </div>
      <form className="lm-direct-invite-form" onSubmit={(event) => void sendDirectInvite(event)}>
        <label htmlFor="lm-direct-invite-email">{t.shareDialog.directEmailLabel}</label>
        <div className="lm-direct-invite-row">
          <input
            id="lm-direct-invite-email"
            type="email"
            value={inviteEmail}
            onChange={(event) => setInviteEmail(event.target.value)}
            placeholder={t.shareDialog.directEmailPlaceholder}
            disabled={busy}
          />
          <button type="submit" className="lm-primary-button" disabled={busy || !inviteEmail.trim()}>
            <Mail size={14}/> {t.shareDialog.sendInvite}
          </button>
        </div>
      </form>
      {directNotice && <p className="lm-share-notice" role="status">{directNotice}</p>}
      <div className="lm-share-link-divider"><span>{t.shareDialog.orInviteLink}</span></div>
      <button type="button" className="lm-secondary-button lm-wide-button" disabled={busy} onClick={() => void create()}><Link2 size={16}/> {t.shareDialog.createLink}</button>
      {created && <LinkField key={created.id} id="lm-share-url" label={t.shareDialog.newLinkLabel} copyLabel={t.shareDialog.copyAria} url={`${location.origin}/invite#${created.token}`}/>}
      {!!directInvites.length && <div className="lm-share-existing"><span className="lm-eyebrow">{t.shareDialog.directInvitesHeading(directInvites.length)}</span>
        {directInvites.map((invite) => <div key={invite.id} className="lm-share-member-row">
          <span className="lm-share-member-name" title={invite.email}>{invite.email} · {invite.role === "editor" ? t.common.canEdit : t.common.canView} · {t.shareDialog.expiresOn(new Date(invite.expiresAt).toLocaleDateString(getIntlLocale(locale)))}</span>
          <button type="button" disabled={busy} onClick={() => setConfirmAction({ kind: "revoke-direct", invite })}>{t.shareDialog.revoke}</button>
        </div>)}
      </div>}
      {!!members.length && <div className="lm-share-existing"><span className="lm-eyebrow">{t.shareDialog.membersHeading(members.length)}</span>
        {members.map((member) => {
          const label = member.email || member.subject;
          return <div key={member.subject} className="lm-share-member-row">
            <span className="lm-share-member-name" title={label}>{label}</span>
            <div className="lm-share-member-actions">
              <select
                aria-label={t.shareDialog.memberRoleAria(label)}
                value={member.role}
                disabled={busy}
                onChange={(event) => void changeMemberRole(member, event.target.value as "viewer" | "editor")}
              >
                <option value="editor">{t.common.canEdit}</option>
                <option value="viewer">{t.common.canView}</option>
              </select>
              {target.type === "workspace" && (
                <button
                  type="button"
                  className="lm-share-transfer-btn"
                  disabled={busy}
                  title={t.shareDialog.transferOwnerBtn}
                  onClick={() => setConfirmAction({ kind: "transfer-owner", member })}
                >
                  <Crown size={11} aria-hidden="true" /> {t.shareDialog.transferOwnerBtn}
                </button>
              )}
              <button type="button" disabled={busy} onClick={() => setConfirmAction({ kind: "remove-member", member })}>{t.shareDialog.removeMember}</button>
            </div>
          </div>;
        })}
      </div>}
      {!!links.length && <div className="lm-share-existing"><span className="lm-eyebrow">ACTIVE LINKS / {links.length}</span>
        {links.map((link) => <div key={link.id}><span>{link.role === "editor" ? t.common.canEdit : t.common.canView} · {t.shareDialog.expiresOn(new Date(link.expiresAt).toLocaleDateString(getIntlLocale(locale)))}</span>
          <button type="button" disabled={busy} onClick={() => setConfirmAction({ kind: "revoke-link", linkId: link.id })}>{t.shareDialog.revoke}</button></div>)}
      </div>}
      {error && <p className="lm-form-error" role="alert">{error}</p>}
    </div>}
    <ConfirmDialog
      open={confirmAction !== null}
      eyebrow={t.shareDialog.eyebrow}
      title={
        confirmAction?.kind === "revoke-direct"
          ? t.shareDialog.revokeDirectTitle
          : confirmAction?.kind === "remove-member"
            ? t.shareDialog.removeMemberTitle
            : confirmAction?.kind === "transfer-owner"
              ? t.shareDialog.transferOwnerTitle
              : t.shareDialog.revokeLinkTitle
      }
      description={
        confirmAction?.kind === "revoke-direct"
          ? t.shareDialog.revokeDirectConfirm(confirmAction.invite.email)
          : confirmAction?.kind === "remove-member"
            ? t.shareDialog.removeMemberConfirm(confirmAction.member.email || confirmAction.member.subject)
            : confirmAction?.kind === "transfer-owner"
              ? t.shareDialog.transferOwnerConfirm(confirmAction.member.email || confirmAction.member.subject)
              : t.shareDialog.revokeConfirm
      }
      confirmLabel={
        confirmAction?.kind === "remove-member"
          ? t.shareDialog.removeMember
          : confirmAction?.kind === "transfer-owner"
            ? t.shareDialog.transferOwnerBtn
            : t.shareDialog.revoke
      }
      busyLabel={t.shareDialog.processing}
      onConfirm={async () => {
        if (!confirmAction) return;
        if (confirmAction.kind === "revoke-direct") await performRevokeDirect(confirmAction.invite);
        else if (confirmAction.kind === "remove-member") await performRemoveMember(confirmAction.member);
        else if (confirmAction.kind === "transfer-owner") await performTransferOwnership(confirmAction.member);
        else await performRevoke(confirmAction.linkId);
      }}
      onClose={() => setConfirmAction(null)}
    />
  </dialog>;
}
