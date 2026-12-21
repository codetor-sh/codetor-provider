// State contract of the in-terminal /connect dialog (hooks/connect-ui.tsx).
export type Provider = { n: number; name: string; id: string; popular: boolean; hasKey: boolean; free: boolean; tested: boolean; active: boolean; oauth?: boolean; local?: boolean; who?: string };
export type ModelRow = { id: string; name: string; free: boolean; ctx: number };
export type DialogState = {
  screen: 'providers' | 'key' | 'models' | 'busy';
  query: string;
  providers: Provider[];
  active: string;
  model: string;
  own: boolean;
  routed: boolean;
  recent: { provider: string; model: string }[];
  favorites?: { provider: string; model: string }[];
  canFallback: boolean;
  fallback: boolean;
  provider: string;
  models: ModelRow[];
  page?: number;
  confirm?: boolean;
  def: string;
  note: string;
};

// Where requests go right now: drawn as the yellow band above the prompt while another provider is in use.
export type Now = { name: string; model: string; own: boolean; paid: boolean; update: string; plan?: string; spent?: string };

declare module 'claude-code' {
  interface PluginState {
    connect: { dialog: Shaped<DialogState>; now: Now };
  }
}
