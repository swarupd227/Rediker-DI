// Wires block actions to the shell (spec 6.12 Explain, 6.13 source chips).
// Blocks never call APIs; everything they can do goes through this host.
import { useMemo } from 'react';
import { useNavigate } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import type { Block, BlockAction, ContextRef } from '@rdi/block-schemas';
import type { BlockHost } from '@rdi/blocks';
import { tableCsv } from '@rdi/blocks';
import { useToast } from '@rdi/ui';
import { useSession } from '../session/SessionProvider.tsx';
import { APP_META } from './apps.tsx';
import { opensBeside, viewLabel } from './paneViews.ts';
import { useUi } from './uiStore.ts';

const humanise = (metricRef: string) => metricRef.replace(/^metric:/, '').replaceAll('_', ' ');

function labelOf(block: Block, action?: BlockAction): string {
  const metricRef = action?.params?.metricRef;
  if (typeof metricRef === 'string') {
    if (block.type === 'kpi_group') return block.data.items.find((i) => i.metricRef === metricRef)?.label ?? humanise(metricRef);
    return humanise(metricRef);
  }
  if (block.type === 'kpi') return block.data.label;
  return block.title ?? block.type.replace('_', ' ');
}

export interface ShellHostOptions {
  /** The thread the blocks belong to; without one (Home), follow-ups start a new thread. */
  threadId?: string;
}

/** Hands the browser a CSV file. The byte-order mark makes Excel read names with accents correctly. */
function downloadCsv(title: string, csv: string) {
  const url = URL.createObjectURL(new Blob(['\uFEFF', csv], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = `${title.replace(/[^\p{L}\p{N} _-]+/gu, '').trim() || 'table'}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

export function useShellBlockHost({ threadId }: ShellHostOptions = {}): BlockHost {
  const { session, api, send, startThread } = useSession();
  const navigate = useNavigate();
  const toast = useToast();
  const client = useQueryClient();
  const { openWorkspace } = useUi.getState();

  return useMemo<BlockHost>(() => {
    const ask = async (text: string, context: ContextRef[] = []) => {
      if (threadId) return send(threadId, text, context);
      const id = await startThread(text, context);
      navigate(`/c/${id}`);
    };

    return {
      canViewSql: session.permissions.queryBrowser,
      onNavigate: (link) => {
        // During a task, a view opens beside it, so the conversation keeps its place.
        if (threadId && opensBeside(link)) return openWorkspace({ kind: 'page', path: link, label: viewLabel(link, Object.values(APP_META)) });
        return void navigate(link);
      },
      onAction: (block, action) => {
        const label = labelOf(block, action);
        switch (action.kind) {
          case 'explain':
            void ask(`Explain ${label}`, [{ type: 'block', ref: block.id, label }]);
            return;
          case 'open_workspace':
            // The rows open beside the conversation; "Ask about this" in the pane puts them on the next message.
            openWorkspace({ kind: 'block', block, label: block.title ?? label, threadId });
            return;
          case 'pin':
            // A card without a heading of its own keeps the name it was pinned under.
            void api.pin({ ...block, title: block.title ?? label }).then(
              () => {
                toast.show('Pinned to Home');
                void client.invalidateQueries({ queryKey: ['pins'] });
              },
              (e: unknown) => toast.show((e as { status?: number }).status === 409 ? 'Home holds 20 pins. Remove one and try again.' : 'That could not be pinned. Try again.'),
            );
            return;
          case 'drill':
          case 'ask_followup':
            void ask(String(action.params?.question ?? `Drill into ${String(action.params?.category ?? label)}`), [{ type: 'block', ref: block.id, label }]);
            return;
          default:
            toast.show(`${action.label} is not available yet`);
        }
      },
      onSourceOpen: (block, source) => {
        if (source.kind === 'metric') {
          void ask(`Explain ${source.label.replace(/ \(definition\)$/, '')}`, [{ type: 'block', ref: block.id, label: source.label }]);
        } else {
          // The dictionary lists what is read from that AdminPlus table.
          void navigate(`/dictionary?find=${encodeURIComponent(source.label.replace(/^Rediker /, ''))}`);
        }
      },
      onCancelRun: (runId) => void api.cancelRun(runId),
      // The file is written only once the export is on record.
      onExport: (block) => {
        const title = block.title ?? 'Table';
        void api.exportLog({ format: 'csv', title, page: window.location.pathname, rows: block.data.rows?.length ?? 0 }).then(
          () => downloadCsv(title, tableCsv(block)),
          () => toast.show('The export could not be recorded, so nothing was saved. Try again.'),
        );
      },
      onRetry: (block) => void ask('Try that again', [{ type: 'block', ref: block.id, label: block.title ?? 'previous answer' }]),
      onNoticeOption: (block, optionId) => {
        const option = block.type === 'notice' ? block.data.options?.find((o) => o.id === optionId) : undefined;
        if (option) void ask(option.label);
      },
    };
  }, [session, api, send, startThread, navigate, toast, client, threadId, openWorkspace]);
}
