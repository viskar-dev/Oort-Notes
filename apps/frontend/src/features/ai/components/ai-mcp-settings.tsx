import { useEffect, useState } from 'react';
import { Cable, ChevronDown, Copy, Eye, EyeOff, MoreHorizontal, RefreshCw } from 'lucide-react';
import { toast } from 'sonner';
import { ConfirmAlertDialog } from '@/components/global/common/ConfirmAlertDialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { aiMcpInfo, aiRotateMcpToken, type AiConnectionInfo } from '../ai-ipc';
import { AI_ICON_BUTTON, AI_INPUT, AI_PRIMARY } from './ai-settings-styles';

const POLICIES = { ask: 'Ask for confirmation', auto_confirm: 'Allow without asking' };
const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

interface Props {
  policy: string;
  policyDirty: boolean;
  loading: boolean;
  saving: boolean;
  onPolicyChange: (policy: string) => void;
  onSavePolicy: () => Promise<void>;
}

export function AiMcpSettings({
  policy,
  policyDirty,
  loading,
  saving,
  onPolicyChange,
  onSavePolicy,
}: Props) {
  const [open, setOpen] = useState(false);
  const [info, setInfo] = useState<AiConnectionInfo | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [revealed, setRevealed] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [rotating, setRotating] = useState(false);
  const [confirmRotate, setConfirmRotate] = useState(false);
  const [error, setError] = useState('');
  const url = info ? `http://127.0.0.1:${info.port}/mcp?access_token=${info.token}` : '';
  const maskedUrl = info ? `http://127.0.0.1:${info.port}/mcp?access_token=••••••••••••` : '';

  useEffect(() => {
    if (!open) return;
    let active = true;
    aiMcpInfo()
      .then((value) => {
        if (active) {
          setInfo(value);
          setLoaded(true);
        }
      })
      .catch((error) => {
        if (active) {
          setError(errorText(error));
          setLoaded(true);
        }
      });
    return () => {
      active = false;
    };
  }, [open]);

  async function refresh() {
    setRefreshing(true);
    setError('');
    try {
      setInfo(await aiMcpInfo());
      setLoaded(true);
    } catch (error) {
      setError(errorText(error));
    } finally {
      setRefreshing(false);
    }
  }

  async function rotate() {
    setRotating(true);
    setError('');
    try {
      setInfo(await aiRotateMcpToken());
      setRevealed(false);
      setConfirmRotate(false);
      toast.success('MCP access token rotated');
    } catch (error) {
      setError(errorText(error));
      setConfirmRotate(false);
    } finally {
      setRotating(false);
    }
  }

  return (
    <>
      <details
        className="group/advanced border-t border-white/[0.06]"
        onToggle={(event) => {
          setOpen(event.currentTarget.open);
          if (!event.currentTarget.open) setRevealed(false);
        }}
      >
        <summary className="flex cursor-pointer list-none items-center gap-3 py-5 outline-none transition-colors focus-visible:ring-2 focus-visible:ring-primary/50 [&::-webkit-details-marker]:hidden">
          <Cable className="h-4 w-4 shrink-0 text-muted-foreground" strokeWidth={1.5} />
          <span className="min-w-0 flex-1">
            <span className="block text-[13px] font-medium text-ink">Advanced</span>
            <span className="mt-0.5 block text-xs text-muted-foreground">
              External AI tools and permissions
            </span>
          </span>
          <ChevronDown className="h-4 w-4 text-muted-foreground transition-transform group-open/advanced:rotate-180" />
        </summary>
        <div className="space-y-5 pb-5">
          <div>
            <div className="flex items-center justify-between gap-3">
              <h2 className="text-[13px] font-medium text-ink">MCP connection</h2>
              <span className="flex items-center gap-2 text-xs text-muted-foreground">
                <span
                  className={`h-1.5 w-1.5 rounded-full ${info ? 'bg-emerald-500' : 'bg-fg-3'}`}
                />
                {info ? 'Available' : loaded ? 'Not running' : 'Checking…'}
                <button
                  className={`${AI_ICON_BUTTON} h-6 w-6`}
                  aria-label="Refresh MCP status"
                  disabled={refreshing}
                  onClick={() => void refresh()}
                >
                  <RefreshCw className={`h-3 w-3 ${refreshing ? 'animate-spin' : ''}`} />
                </button>
              </span>
            </div>

            {info && (
              <>
                <div className="relative mt-3">
                  <input
                    aria-label="MCP URL"
                    readOnly
                    value={revealed ? url : maskedUrl}
                    onFocus={(event) => event.currentTarget.select()}
                    className={`${AI_INPUT} pr-28 font-mono text-xs`}
                  />
                  <div className="absolute inset-y-0 right-1 flex items-center">
                    <button
                      className={AI_ICON_BUTTON}
                      aria-label={revealed ? 'Hide MCP token' : 'Reveal MCP token'}
                      title={revealed ? 'Hide token' : 'Reveal token'}
                      onClick={() => setRevealed((value) => !value)}
                    >
                      {revealed ? (
                        <EyeOff className="h-3.5 w-3.5" />
                      ) : (
                        <Eye className="h-3.5 w-3.5" />
                      )}
                    </button>
                    <button
                      className={AI_ICON_BUTTON}
                      aria-label="Copy MCP URL"
                      title="Copy connection URL"
                      onClick={() =>
                        void navigator.clipboard
                          .writeText(url)
                          .then(() => toast.success('MCP URL copied'))
                          .catch(() => setError('Could not copy the connection URL'))
                      }
                    >
                      <Copy className="h-3.5 w-3.5" />
                    </button>
                    <DropdownMenu>
                      <DropdownMenuTrigger
                        render={
                          <button className={AI_ICON_BUTTON} aria-label="MCP connection options">
                            <MoreHorizontal className="h-4 w-4" />
                          </button>
                        }
                      />
                      <DropdownMenuContent align="end" className="w-48">
                        <DropdownMenuItem onClick={() => setConfirmRotate(true)}>
                          Rotate access token
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>
                </div>
                <p className="mt-2 text-xs text-muted-foreground">
                  {info.active_canvas
                    ? `Active canvas: ${info.active_canvas.name}`
                    : 'Open a canvas before using an external client.'}{' '}

                </p>
              </>
            )}
          </div>
          <div className="border-t border-white/[0.06] pt-5">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <label htmlFor="ai-destructive-policy" className="text-[13px] font-medium text-ink">
                  External deletion approvals
                </label>

              </div>
              <div className="w-full shrink-0 sm:w-52">
                <Select
                  items={POLICIES}
                  value={policy}
                  disabled={loading || saving}
                  onValueChange={(value) => {
                    if (value) onPolicyChange(String(value));
                  }}
                >
                  <SelectTrigger id="ai-destructive-policy" className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {Object.entries(POLICIES).map(([id, label]) => (
                      <SelectItem key={id} value={id}>
                        {label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
            {policy === 'auto_confirm' && (
              <p className="mt-3 text-xs leading-relaxed text-amber-400">
                Connected external clients can delete canvas content without an additional prompt.
              </p>
            )}
            {policyDirty && (
              <div className="mt-4 flex justify-end">
                <button
                  className={AI_PRIMARY}
                  disabled={saving}
                  onClick={() => void onSavePolicy()}
                >
                  {saving ? 'Saving…' : 'Save permissions'}
                </button>
              </div>
            )}
          </div>
          {error && (
            <p role="alert" className="text-xs leading-relaxed text-destructive">
              {error}
            </p>
          )}
        </div>
      </details>
      <ConfirmAlertDialog
        open={confirmRotate}
        onOpenChange={setConfirmRotate}
        title="Rotate the MCP access token?"
        description="External clients using the old URL will disconnect and need the new one. Your in-app ChatGPT connection won't be affected."
        confirmLabel="Rotate token"
        disabled={rotating}
        keepOpen
        confirmBusyLabel={rotating ? 'Rotating…' : undefined}
        onConfirm={() => void rotate()}
      />
    </>
  );
}
