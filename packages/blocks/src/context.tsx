import { createContext, useContext, type ReactNode } from 'react';
import type { Block, BlockAction, Source, TableBlock } from '@rdi/block-schemas';

/**
 * What blocks can ask the host to do. The host (canvas, gallery, Home) wires these to the
 * Experience Layer; blocks never call APIs themselves.
 */
export interface BlockHost {
  onAction?: (block: Block, action: BlockAction) => void;
  onSourceOpen?: (block: Block, source: Source) => void;
  onCancelRun?: (runId: string) => void;
  /** Saves a table as a file; without it no download is offered. */
  onExport?: (block: TableBlock) => void;
  onRetry?: (block: Block) => void;
  onNoticeOption?: (block: Block, optionId: string) => void;
  /** Opens an in-app deep link (list items, text links) in the host's router. */
  onNavigate?: (link: string) => void;
  /** Whether the user may see SQL in plan steps (Query Browser permission, FE-EXP-061). */
  canViewSql?: boolean;
  now?: () => number;
  /** The build the page already names in its header: blocks from it don't repeat "Data as of". */
  pageBuildId?: string;
  /** The page shows each block's source another way (Home's figure tiles carry their own ⓘ). */
  hideSources?: boolean;
}

const BlockHostContext = createContext<BlockHost>({});

export const BlockHostProvider = ({ value, children }: { value: BlockHost; children: ReactNode }) => (
  <BlockHostContext.Provider value={value}>{children}</BlockHostContext.Provider>
);

export const useBlockHost = () => useContext(BlockHostContext);
