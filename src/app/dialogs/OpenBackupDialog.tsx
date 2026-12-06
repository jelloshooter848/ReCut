/**
 * File › Open Backup… dialog (#189).
 *
 * Lists dated project backups stored under `<userData>/backups/` and opens the selected backup as
 * a new unsaved project (`projectPath: null, dirty: true`) so the user can inspect it and Save As
 * without silently overwriting the current project file.
 */
import React, { useEffect, useState } from 'react';
import { create } from 'zustand';
import { Dialog } from '@/components/ui/Dialog';
import { Button } from '@/components/ui/Button';
import { toast } from '@/components/ui/toastStore';
import { useStore } from '@/state/store';
import { projectFromReply, recutApi } from '@/state/mediaActions';
import type { ProjectBackupInfo } from '@shared/ipc';
import { checkMissingMedia, confirmDiscardIfDirty } from '@/app/project';

interface OpenBackupDialogState { open: boolean; setOpen(open: boolean): void }
export const useOpenBackupDialog = create<OpenBackupDialogState>()((set) => ({
  open: false,
  setOpen: (open) => set({ open }),
}));
export function openBackupDialog(): void { useOpenBackupDialog.getState().setOpen(true); }
export function closeBackupDialog(): void { useOpenBackupDialog.getState().setOpen(false); }

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

export function OpenBackupDialog() {
  const open = useOpenBackupDialog((s) => s.open);
  const currentProjectId = useStore((s) => s.project.id);
  const [scope, setScope] = useState<'current' | 'all'>('current');
  const [backups, setBackups] = useState<ProjectBackupInfo[]>([]);
  const [loading, setLoading] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [opening, setOpening] = useState(false);

  useEffect(() => {
    if (!open) return;
    let alive = true;
    const api = recutApi();
    if (!api?.listProjectBackups) {
      setBackups([]);
      return;
    }
    setLoading(true);
    void api.listProjectBackups(scope === 'current' ? currentProjectId : undefined)
      .then((list) => {
        if (!alive) return;
        setBackups(list);
        setSelected((prev) => (prev && list.some((b) => b.path === prev) ? prev : (list[0]?.path ?? null)));
      })
      .catch(() => { if (alive) setBackups([]); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [open, scope, currentProjectId]);

  if (!open) return null;

  const openSelected = async () => {
    const api = recutApi();
    if (!selected || !api?.loadProjectBackup || opening) return;
    setOpening(true);
    try {
      if (!(await confirmDiscardIfDirty())) return;
      const reply = await api.loadProjectBackup(selected);
      if (!reply.ok) {
        toast('error', reply.error);
        return;
      }
      const project = await projectFromReply(reply);
      // Open as a new unsaved copy so saving requires explicit Save As and never silently clobbers the live file.
      useStore.getState().loadProjectData(project, null);
      useStore.setState({ dirty: true });
      toast('ok', `Opened backup of ${project.name} as an unsaved copy — use File › Save As to save it`);
      closeBackupDialog();
      void checkMissingMedia();
    } catch (e) {
      toast('error', `Could not open backup: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setOpening(false);
    }
  };

  return (
    <Dialog
      open
      title="Open Backup"
      onClose={closeBackupDialog}
      width={560}
      onSubmit={() => { void openSelected(); }}
      submitDisabled={!selected || opening}
      footer={
        <>
          <Button onClick={closeBackupDialog}>Cancel</Button>
          <Button variant="primary" onClick={() => { void openSelected(); }} disabled={!selected || opening}>
            {opening ? 'Opening…' : 'Open as Unsaved Copy'}
          </Button>
        </>
      }
    >
      <div className="col" style={{ gap: 10 }}>
        <div className="row" style={{ gap: 6, justifyContent: 'space-between', alignItems: 'center' }}>
          <span className="text-dim text-sm">
            Dated backups are kept automatically on save outside the project folder.
          </span>
          <div className="row" style={{ gap: 4 }}>
            <Button size="sm" variant={scope === 'current' ? 'primary' : 'ghost'} onClick={() => setScope('current')}>
              This project
            </Button>
            <Button size="sm" variant={scope === 'all' ? 'primary' : 'ghost'} onClick={() => setScope('all')}>
              All projects
            </Button>
          </div>
        </div>
        <div
          style={{
            border: '1px solid var(--border)', borderRadius: 4, maxHeight: 280, overflow: 'auto',
            background: 'var(--bg-1)',
          }}
        >
          {loading ? (
            <div className="text-dim text-sm" style={{ padding: 14 }}>Loading backups…</div>
          ) : backups.length === 0 ? (
            <div className="text-dim text-sm" style={{ padding: 14 }}>
              No dated backups found {scope === 'current' ? 'for this project yet' : 'yet'}. Save a project to create one.
            </div>
          ) : (
            backups.map((b) => {
              const active = b.path === selected;
              return (
                <div
                  key={b.path}
                  role="option"
                  aria-selected={active}
                  tabIndex={0}
                  onClick={() => setSelected(b.path)}
                  onDoubleClick={() => { setSelected(b.path); void openSelected(); }}
                  onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setSelected(b.path); } }}
                  className="row"
                  style={{
                    padding: '7px 10px', cursor: 'pointer', justifyContent: 'space-between', alignItems: 'center',
                    background: active ? 'var(--accent-bg, rgba(77,124,254,0.22))' : 'transparent',
                    borderBottom: '1px solid var(--border-subtle, rgba(255,255,255,0.05))',
                  }}
                >
                  <div className="col" style={{ gap: 2, minWidth: 0 }}>
                    <span className="ellipsis" style={{ fontWeight: 500 }}>{b.projectName}</span>
                    <span className="text-dim text-xs">{new Date(b.savedAt).toLocaleString()}</span>
                  </div>
                  <span className="text-faint text-xs mono">{formatBytes(b.sizeBytes)}</span>
                </div>
              );
            })
          )}
        </div>
      </div>
    </Dialog>
  );
}
