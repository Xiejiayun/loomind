import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Eye, EyeOff, Presentation, Radio, Users, X } from "lucide-react";
import { collectAllTopics, hex8ToCss, richTextToPlainText, type MindmapDocument } from "@mindmap/core";
import type { ExtendedPeerPresence } from "./collab-api.js";
import { useI18n } from "./i18n.js";

function peerInitials(peer: ExtendedPeerPresence): string {
  const source = (peer.name || peer.email || "?").trim();
  return source.slice(0, 1).toUpperCase();
}

function peerLabel(peer: ExtendedPeerPresence): string {
  if (peer.email && peer.name && peer.email !== peer.name) {
    return `${peer.name} (${peer.email})`;
  }
  return peer.email || peer.name;
}

export function PresenceBar({
  peers,
  doc,
  followingPeerId,
  presenting,
  canPresent = true,
  onJumpToPeer,
  onToggleFollowPeer,
  onTogglePresenting,
}: {
  peers: ExtendedPeerPresence[];
  doc: MindmapDocument;
  followingPeerId: string | null;
  presenting: boolean;
  canPresent?: boolean;
  onJumpToPeer: (peer: ExtendedPeerPresence) => void;
  onToggleFollowPeer: (peerId: string | null) => void;
  onTogglePresenting: () => void;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);

  const topicTitles = useMemo(() => {
    const map = new Map<string, string>();
    for (const sheet of doc.sheets) {
      for (const [id, topic] of collectAllTopics(sheet)) {
        map.set(id, richTextToPlainText(topic.title) || t.review.untitled);
      }
    }
    return map;
  }, [doc.sheets, t.review.untitled]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (wrapRef.current && event.target instanceof Node && !wrapRef.current.contains(event.target)) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const activePresenter = peers.find((peer) => peer.presenting);
  const followedPeer = followingPeerId ? peers.find((peer) => peer.peerId === followingPeerId) ?? null : null;

  const topicBadgeFor = (peer: ExtendedPeerPresence): string | null => {
    const firstId = peer.selectedTopicIds[0];
    if (!firstId) return null;
    return topicTitles.get(firstId) ?? null;
  };

  const floatingBanners = (
    <>
      {followedPeer && (
        <div className="lm-collab-floating-pill is-following" role="status" aria-live="polite">
          <span
            className="lm-collab-pill-dot"
            style={{ backgroundColor: hex8ToCss(followedPeer.color) }}
            aria-hidden="true"
          />
          <span>{t.editorWorkspace.followingPeer(followedPeer.name)}</span>
          <button
            type="button"
            className="lm-collab-pill-action"
            onClick={() => onToggleFollowPeer(null)}
          >
            {t.editorWorkspace.stopFollowing}
          </button>
        </div>
      )}

      {!followedPeer && presenting && (
        <div className="lm-collab-floating-pill is-presenting" role="status" aria-live="polite">
          <Radio size={13} aria-hidden="true" />
          <span>{t.editorWorkspace.presentingSelfBanner}</span>
          <button type="button" className="lm-collab-pill-action" onClick={onTogglePresenting}>
            {t.editorWorkspace.presentStop}
          </button>
        </div>
      )}

      {!followedPeer && !presenting && activePresenter && (
        <div className="lm-collab-floating-pill is-presenter-invite" role="status" aria-live="polite">
          <Presentation size={13} aria-hidden="true" />
          <span>{t.editorWorkspace.presenterActiveBanner(activePresenter.name)}</span>
          <button
            type="button"
            className="lm-collab-pill-action is-primary"
            onClick={() => {
              onToggleFollowPeer(activePresenter.peerId);
              onJumpToPeer(activePresenter);
            }}
          >
            {t.editorWorkspace.followPresenterBtn}
          </button>
        </div>
      )}
    </>
  );

  return (
    <div ref={wrapRef} className="lm-presence-wrap">
      {peers.length > 0 && (
        <div className="lm-collab-peers" role="group" aria-label={t.editorWorkspace.onlinePeers(peers.length)}>
          {peers.slice(0, 4).map((peer) => {
            const color = hex8ToCss(peer.color);
            const topicTitle = topicBadgeFor(peer);
            const isFollowing = followingPeerId === peer.peerId;
            const tooltip = [
              peerLabel(peer),
              topicTitle ? t.editorWorkspace.peerTopicBadge(topicTitle) : null,
              peer.presenting ? t.editorWorkspace.presenterActiveBanner(peer.name) : null,
            ]
              .filter(Boolean)
              .join(" · ");
            return (
              <button
                key={peer.peerId}
                type="button"
                className={`lm-collab-avatar-btn${isFollowing ? " is-following" : ""}${peer.presenting ? " is-presenting" : ""}`}
                style={{
                  backgroundColor: color,
                  boxShadow: `0 0 0 2px var(--lm-bg-app), 0 0 0 3.5px ${color}`,
                }}
                title={tooltip}
                aria-label={t.editorWorkspace.jumpToPeer(peer.name)}
                aria-pressed={isFollowing}
                onClick={() => onJumpToPeer(peer)}
              >
                <span>{peerInitials(peer)}</span>
                {peer.presenting && <span className="lm-collab-presenting-dot" aria-hidden="true" />}
              </button>
            );
          })}
          <button
            type="button"
            className="lm-collab-count-btn"
            aria-expanded={open}
            aria-haspopup="dialog"
            title={t.editorWorkspace.onlinePeers(peers.length)}
            onClick={() => setOpen((value) => !value)}
          >
            <Users size={11} aria-hidden="true" />
            <span>{peers.length}</span>
          </button>
        </div>
      )}

      {canPresent && (peers.length > 0 || presenting) && (
        <button
          type="button"
          className={`lm-editor-nav-btn lm-present-btn${presenting ? " is-active" : ""}`}
          aria-pressed={presenting}
          title={presenting ? t.editorWorkspace.presentStop : t.editorWorkspace.presentStart}
          onClick={onTogglePresenting}
        >
          {presenting ? <Radio size={13} aria-hidden="true" /> : <Presentation size={13} aria-hidden="true" />}
          <span className="@max-[1660px]/toolbar:sr-only">
            {presenting ? t.editorWorkspace.presentStop : t.editorWorkspace.presentStart}
          </span>
        </button>
      )}

      {open && peers.length > 0 && (
        <div
          className="lm-editor-popover lm-presence-popover"
          role="dialog"
          aria-label={t.editorWorkspace.peerRosterHeading(peers.length)}
        >
          <div className="lm-editor-popover-head lm-presence-popover-head">
            <span>{t.editorWorkspace.peerRosterHeading(peers.length)}</span>
            <button
              type="button"
              className="lm-icon-button-sm"
              aria-label={t.common.close}
              onClick={() => setOpen(false)}
            >
              <X size={13} />
            </button>
          </div>
          <div className="lm-editor-popover-list">
            {peers.map((peer) => {
              const color = hex8ToCss(peer.color);
              const topicTitle = topicBadgeFor(peer);
              const isFollowing = followingPeerId === peer.peerId;
              return (
                <div key={peer.peerId} className="lm-presence-row">
                  <button
                    type="button"
                    className="lm-presence-peer-main"
                    onClick={() => {
                      onJumpToPeer(peer);
                      setOpen(false);
                    }}
                    title={t.editorWorkspace.jumpToPeer(peer.name)}
                  >
                    <span
                      className="lm-collab-avatar"
                      style={{ backgroundColor: color, boxShadow: `0 0 0 1.5px ${color}` }}
                      aria-hidden="true"
                    >
                      {peerInitials(peer)}
                    </span>
                    <span className="lm-presence-peer-copy">
                      <strong>
                        {peer.name}
                        {peer.presenting && (
                          <span className="lm-presence-tag">{t.editorWorkspace.presentStart}</span>
                        )}
                      </strong>
                      {peer.email && peer.email !== peer.name && <small>{peer.email}</small>}
                      {topicTitle && (
                        <small className="lm-presence-topic-badge">{t.editorWorkspace.peerTopicBadge(topicTitle)}</small>
                      )}
                    </span>
                  </button>
                  <button
                    type="button"
                    className={`lm-presence-follow-btn${isFollowing ? " is-active" : ""}`}
                    aria-pressed={isFollowing}
                    onClick={() => {
                      onToggleFollowPeer(isFollowing ? null : peer.peerId);
                      setOpen(false);
                    }}
                  >
                    {isFollowing ? <EyeOff size={12} aria-hidden="true" /> : <Eye size={12} aria-hidden="true" />}
                    <span>{isFollowing ? t.editorWorkspace.stopFollowing : t.editorWorkspace.followPeer(peer.name)}</span>
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {typeof document !== "undefined"
        ? createPortal(floatingBanners, wrapRef.current?.closest(".lm-theme") ?? document.body)
        : floatingBanners}
    </div>
  );
}
