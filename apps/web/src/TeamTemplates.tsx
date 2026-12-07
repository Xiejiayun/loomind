import { useEffect, useState } from "react";
import { CopyPlus, Trash2 } from "lucide-react";
import { copyTeamTemplate, listTeamTemplates, removeTeamTemplate, type TeamTemplate, type WorkspaceSummary } from "./api.js";
import { ConfirmDialog } from "./ConfirmDialog.js";
import { useI18n } from "./i18n.js";

export type OpenTemplateCopy = (id: string, title: string, workspaceId: string) => void;

export function TeamTemplates({ space, refresh, onCopy }: { space: WorkspaceSummary; refresh: number; onCopy: OpenTemplateCopy }) {
  const { t } = useI18n();
  const [items, setItems] = useState<TeamTemplate[]>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [pendingRemove, setPendingRemove] = useState<TeamTemplate | null>(null);
  useEffect(() => {
    let active = true;
    setError("");
    listTeamTemplates(space.id).then((list) => { if (active) setItems(list); }, (reason) => {
      if (active) setError(reason instanceof Error ? reason.message : t.mapList.teamError);
    });
    return () => { active = false; };
  }, [space.id, refresh, attempt, t.mapList.teamError]);

  async function act(item: TeamTemplate, remove = false) {
    if (busy) return;
    setBusy(true); setError("");
    try {
      if (remove) {
        await removeTeamTemplate(space.id, item.id); setItems((current) => current?.filter((entry) => entry.id !== item.id));
      } else {
        const map = await copyTeamTemplate(space.id, item.id); onCopy(map.id, map.title, map.workspaceId);
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : t.mapList.teamError);
      if (remove) throw reason;
    }
    finally { setBusy(false); }
  }

  return <section className="lm-team-templates" aria-label={t.mapList.teamHeading(space.name)}>
    <div className="lm-team-templates-head">
      <div>
        <h2>{t.mapList.teamHeading(space.name)}</h2>
        <p>{t.mapList.teamHint}</p>
      </div>
    </div>
    {error && <p role="alert" className="lm-form-error">{error} <button type="button" className="lm-secondary-button" onClick={() => setAttempt((value) => value + 1)}>{t.common.retry}</button></p>}
    {items?.length === 0 && <p className="lm-muted">{t.mapList.teamEmpty}</p>}
    {items && items.length > 0 && (
      <div className="lm-team-template-grid">
        {items.map((item) => (
          <div key={item.id} className="lm-team-template-row">
            <strong>{item.title}</strong>
            {space.role !== "viewer" && (
              <div className="lm-team-template-actions">
                <button type="button" className="lm-secondary-button" aria-label={t.mapList.teamCopy(item.title)} disabled={busy} onClick={() => void act(item)}>
                  <CopyPlus size={14}/>{t.mapList.teamCreate}
                </button>
                <button type="button" className="lm-icon-button-sm" title={t.mapList.teamRemove(item.title)} aria-label={t.mapList.teamRemove(item.title)} disabled={busy} onClick={() => setPendingRemove(item)}>
                  <Trash2 size={14}/>
                </button>
              </div>
            )}
          </div>
        ))}
      </div>
    )}
    <ConfirmDialog
      open={pendingRemove !== null}
      eyebrow="TEAM TEMPLATE"
      title={t.mapList.teamRemoveTitle}
      description={pendingRemove ? t.mapList.teamConfirm(pendingRemove.title) : ""}
      confirmLabel={t.mapList.teamRemoveBtn}
      busyLabel={t.deleteDialog.deleting}
      onConfirm={async () => {
        if (pendingRemove) await act(pendingRemove, true);
      }}
      onClose={() => setPendingRemove(null)}
    />
  </section>;
}
