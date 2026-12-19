import { invoke } from '@tauri-apps/api/core';

export type AiProvider = 'api' | 'chatgpt';
export interface AiProviderConfig { provider: AiProvider; chatgpt_model: string | null }
export interface ChatgptLogin { id: string; url: string; expires_at: number }
export interface ChatgptAccount { id: string; label: string; email: string | null; connected: boolean; plan_enabled: boolean }
export interface ChatgptStatus { accounts: ChatgptAccount[]; active_id: string | null; login: ChatgptLogin | null; error: string | null; notice_pending: boolean }
export interface ChatgptModel { id: string; name: string }

export const aiGetProvider = () => invoke<AiProviderConfig>('get_ai_provider');
export const aiSetProvider = (config: AiProviderConfig) => invoke<AiProviderConfig>('set_ai_provider', { config });
export const chatgptStatus = () => invoke<ChatgptStatus>('chatgpt_status');
export const chatgptBeginLogin = (accountId: string | null, enablePlan = false, newAccount = false) => invoke<ChatgptLogin>('chatgpt_begin_login', { accountId, enablePlan, newAccount });
export const chatgptCancelLogin = (id: string) => invoke<void>('chatgpt_cancel_login', { id });
export const chatgptOpenLogin = (id: string) => invoke<void>('chatgpt_open_login', { id });
export const chatgptSelectAccount = (id: string) => invoke<void>('chatgpt_select_account', { id });
export const chatgptLogout = (id: string) => invoke<string | null>('chatgpt_logout', { id });
export const chatgptModels = () => invoke<ChatgptModel[]>('chatgpt_models');
export const chatgptAcknowledgePlan = () => invoke<void>('chatgpt_acknowledge_plan');
export const chatgptOpenUsage = () => invoke<void>('chatgpt_open_usage');
