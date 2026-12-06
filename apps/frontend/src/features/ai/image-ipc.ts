import { invoke } from '@tauri-apps/api/core';

export interface ImageConfig {
  enabled: boolean;
  allow_mcp: boolean;
  adapter: 'openai' | 'openai_compatible';
  endpoint: string;
  model: string;
  use_api_key: boolean;
}

export interface ImageSettings {
  config: ImageConfig;
  has_key: boolean;
}

export const getImageSettings = () => invoke<ImageSettings>('get_image_settings');
export const saveImageSettings = (config: ImageConfig, apiKey?: string, removeKey = false) =>
  invoke<ImageSettings>('save_image_settings', { config, apiKey: apiKey || null, removeKey });
