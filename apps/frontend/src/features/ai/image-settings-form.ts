import { z } from 'zod';
import type { ImageConfig, ImageSettings } from './image-ipc';

const baseSchema = z.object({
  enabled: z.boolean(),
  allow_mcp: z.boolean(),
  adapter: z.enum(['openai', 'openai_compatible']),
  endpoint: z.string().trim(),
  model: z.string().trim(),
  use_api_key: z.boolean(),
  api_key: z.string(),
  remove_key: z.boolean(),
});

export type ImageSettingsFormValues = z.infer<typeof baseSchema>;

export function imageEndpoint(value: string): URL | null {
  try {
    const url = new URL(value);
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    return (url.protocol === 'https:' || (url.protocol === 'http:' && local))
      && !url.username && !url.password && !url.search && !url.hash ? url : null;
  } catch { return null; }
}

export function imageSettingsSchema(saved: ImageSettings | null) {
  return baseSchema.superRefine((values, context) => {
    const endpoint = imageEndpoint(values.endpoint);
    if (!endpoint || values.endpoint.length > 8192) {
      context.addIssue({ code: 'custom', path: ['endpoint'], message: 'Enter an HTTPS request URL, or HTTP for localhost, without credentials or query parameters.' });
    }
    if (!values.model || new TextEncoder().encode(values.model).length > 200) {
      context.addIssue({ code: 'custom', path: ['model'], message: 'Enter an image model ID of 1–200 bytes.' });
    }
    if (endpoint?.hostname === 'api.openai.com' && values.adapter !== 'openai') {
      context.addIssue({ code: 'custom', path: ['adapter'], message: 'Choose OpenAI Images for api.openai.com.' });
    }
    const keptKey = saved?.has_key && !values.remove_key
      && endpoint?.href === imageEndpoint(saved.config.endpoint)?.href;
    if (values.enabled && values.use_api_key && !values.api_key.trim() && !keptKey) {
      context.addIssue({ code: 'custom', path: ['api_key'], message: 'Enter an API key for this request URL, or disable image generation.' });
    }
    if (new TextEncoder().encode(values.api_key).length > 4096) {
      context.addIssue({ code: 'custom', path: ['api_key'], message: 'The API key must not exceed 4096 bytes.' });
    }
  });
}

export function imageConfigFromForm(values: ImageSettingsFormValues): ImageConfig {
  // Explicitly pick persisted fields: never send credentials, retired size /
  // encoding overrides, or unexpected properties returned by an older backend.
  return {
    enabled: values.enabled, allow_mcp: values.allow_mcp, adapter: values.adapter,
    endpoint: values.endpoint.trim(), model: values.model.trim(), use_api_key: values.use_api_key,
  };
}

export function imageFormValues(config: ImageConfig): ImageSettingsFormValues {
  return { ...imageConfigFromForm({ ...config, api_key: '', remove_key: false }), api_key: '', remove_key: false };
}

export const EMPTY_IMAGE_FORM: ImageSettingsFormValues = {
  enabled: false, allow_mcp: false, adapter: 'openai', endpoint: '', model: '',
  use_api_key: true, api_key: '', remove_key: false,
};
