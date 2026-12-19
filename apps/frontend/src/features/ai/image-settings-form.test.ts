import { describe, expect, it } from 'vitest';
import { EMPTY_IMAGE_FORM, imageConfigFromForm, imageFormValues, imageSettingsSchema } from './image-settings-form';
import type { ImageConfig, ImageSettings } from './image-ipc';

const config: ImageConfig = {
  enabled: true, allow_mcp: false, adapter: 'openai',
  endpoint: 'https://api.openai.com/v1/images/generations', model: 'gpt-image-2.6-flare', use_api_key: true,
};
const saved: ImageSettings = { config, has_key: true };

describe('minimal image settings', () => {
  it('never copies retired overrides or credentials into persisted config', () => {
    const old = { ...config, size: '512x512', output_format: 'webp' };
    const values = imageFormValues(old);
    expect(values).not.toHaveProperty('size');
    expect(values).not.toHaveProperty('output_format');
    const next = imageConfigFromForm({ ...values, api_key: 'fake-key', remove_key: true });
    expect(next).toEqual(config);
    expect(next).not.toHaveProperty('api_key');
    expect(next).not.toHaveProperty('remove_key');
  });

  it('keeps a stored endpoint-bound key without asking the user to re-enter it', () => {
    expect(imageSettingsSchema(saved).safeParse(imageFormValues(config)).success).toBe(true);
    expect(imageSettingsSchema(saved).safeParse({ ...imageFormValues(config), endpoint: 'https://another.example.com/generate' }).success).toBe(false);
    expect(imageSettingsSchema(saved).safeParse({ ...imageFormValues(config), remove_key: true }).success).toBe(false);
  });

  it('allows disabled generation without a key but rejects malformed connection fields', () => {
    expect(imageSettingsSchema(null).safeParse({ ...imageFormValues(config), enabled: false }).success).toBe(true);
    expect(imageSettingsSchema(null).safeParse(EMPTY_IMAGE_FORM).success).toBe(false);
    expect(imageSettingsSchema(saved).safeParse({ ...imageFormValues(config), endpoint: 'http://remote.example.com/generate' }).success).toBe(false);
    expect(imageSettingsSchema(saved).safeParse({ ...imageFormValues(config), adapter: 'openai_compatible' }).success).toBe(false);
    expect(imageSettingsSchema(saved).safeParse({ ...imageFormValues(config), model: '' }).success).toBe(false);
  });
});
