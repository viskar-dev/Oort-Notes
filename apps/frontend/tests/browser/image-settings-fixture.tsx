import { createRoot } from 'react-dom/client';
import { AiImageSettings } from '../../src/features/ai/components/ai-image-settings';

declare global {
  interface Window {
    __imageSettingsTest: {
      saves: Array<{ config: Record<string, unknown>; apiKey: string | null; removeKey: boolean }>;
      failSave: boolean;
      failLoad: boolean;
    };
  }
}

export function mountImageSettings(failLoad = false) {
  // Include legacy properties to prove the frontend never sends hidden old
  // settings back. This fixture never accesses the keychain or a provider.
  let stored = {
    config: { enabled: true, allow_mcp: false, adapter: 'openai', use_api_key: true,
      endpoint: 'https://api.openai.com/v1/images/generations', model: 'gpt-image-2.6-flare', size: '512x512', output_format: 'jpeg' },
    has_key: true,
  };
  window.__imageSettingsTest = { saves: [], failSave: false, failLoad };
  Object.assign(window, { __TAURI_INTERNALS__: {
    invoke: async (command: string, args: { config: Record<string, unknown>; apiKey: string | null; removeKey: boolean }) => {
      if (command === 'get_image_settings') {
        if (window.__imageSettingsTest.failLoad) throw new Error('Settings unavailable');
        return stored;
      }
      if (command === 'save_image_settings') {
        window.__imageSettingsTest.saves.push(args);
        if (window.__imageSettingsTest.failSave) throw new Error('Settings save failed');
        stored = { config: args.config as typeof stored.config, has_key: args.removeKey ? false : !!args.apiKey || stored.has_key };
        return stored;
      }
      throw new Error(`Unexpected test command: ${command}`);
    },
  } });
  const container = document.createElement('div');
  Object.assign(container.style, { position: 'fixed', inset: '0', padding: '32px', zIndex: '10', background: 'var(--background)' });
  document.body.append(container);
  createRoot(container).render(<AiImageSettings />);
}
