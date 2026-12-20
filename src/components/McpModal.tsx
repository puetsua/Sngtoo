import { useEffect, useState } from "react";
import { Check, Copy, Plug } from "lucide-react";
import { api } from "../api";
import type { TranslationDict } from "../i18n";
import type { McpInfo } from "../types";
import { Switch } from "./Switch";
import { ModalShell } from "./ui";

export function McpModal({
  t, onClose, onEnabledChange,
}: {
  t: TranslationDict; onClose: () => void; onEnabledChange?: (enabled: boolean) => void;
}) {
  const [info, setInfo] = useState<McpInfo | null>(null);
  const [copied, setCopied] = useState(false);
  const [toggling, setToggling] = useState(false);
  const [toggleError, setToggleError] = useState<string | null>(null);

  useEffect(() => { api.getMcpInfo().then(setInfo).catch(() => {}); }, []);

  const toggleEnabled = async () => {
    if (!info || toggling) return;
    setToggling(true);
    setToggleError(null);
    try {
      const next = await api.setMcpEnabled(!info.enabled);
      setInfo(next);
      onEnabledChange?.(next.enabled);
    } catch (e) { setToggleError(String(e)); }
    finally { setToggling(false); }
  };

  const copyConfig = async () => {
    if (!info) return;
    await navigator.clipboard.writeText(info.snippet);
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  };

  return (
    <ModalShell title={t.mcpModalTitle} icon={<Plug aria-hidden="true" className="h-icon-md w-icon-md text-fg-accent" />} closeLabel={t.close} onClose={onClose}>
      <div className="space-y-4 px-5 py-4">
        <p className="text-xs leading-relaxed text-fg-muted">{t.mcpModalDesc}</p>
        {info && (
          <>
            <div className="flex items-center justify-between gap-3 rounded-card border border-line-subtle bg-canvas px-3 py-2.5">
              <div className="min-w-0">
                <div className="text-sm font-medium text-fg-strong">{t.mcpServer}</div>
                <div className="text-xs text-fg-subtle">{t.mcpToggleHint}</div>
              </div>
              <Switch checked={info.enabled} loading={toggling} onChange={() => { void toggleEnabled(); }} label={t.enableMcp} size="lg" />
            </div>

            {(toggleError || (info.enabled && info.error)) && (
              <div role="alert" className="rounded-card border border-line-danger bg-danger-soft px-3 py-2 text-xs text-fg-danger">
                {toggleError || info.error}
              </div>
            )}

            <div className="flex items-center justify-between rounded-card border border-line-subtle bg-canvas px-3 py-2 text-xs">
              <span className="truncate font-mono text-fg">{info.url}</span>
              <span className={`ml-2 shrink-0 rounded-pill px-2 py-0.5 text-xs font-medium ${
                info.running ? "bg-success-soft text-fg-success" : info.enabled ? "bg-danger-soft text-fg-danger" : "bg-state-hover text-fg-muted"
              }`}>
                {info.running ? t.listening : info.enabled ? t.mcpStopped : t.disabled}
              </span>
            </div>

            <div>
              <div className="mb-1.5 flex items-center justify-between">
                <span className="text-sm font-medium text-fg-muted">{t.mcpConfigSnippet}</span>
                <button type="button" onClick={copyConfig} className="ds-focus-ring inline-flex items-center gap-1 rounded-chip px-2 py-0.5 text-sm text-fg-accent hover:bg-state-hover">
                  {copied ? <Check aria-hidden="true" className="h-icon-sm w-icon-sm text-fg-success" /> : <Copy aria-hidden="true" className="h-icon-sm w-icon-sm" />}
                  {copied ? t.copied : t.copyJson}
                </button>
              </div>
              <pre className="overflow-x-auto rounded-card border border-line-subtle bg-inset p-3 font-mono text-sm leading-relaxed text-fg">{info.snippet}</pre>
            </div>

            <div>
              <div className="mb-1.5 text-sm font-medium text-fg-muted">{t.exposedTools}</div>
              <div className="flex flex-wrap gap-1.5">
                {info.tools.map((tool) => (
                  <span key={tool} className="rounded-control border border-line-subtle bg-state-hover px-2 py-0.5 font-mono text-sm text-fg">{tool}</span>
                ))}
              </div>
            </div>
          </>
        )}
      </div>
    </ModalShell>
  );
}
