import * as vscode from 'vscode';

export interface OpenClawConfig {
    host: string;
    port: number;
    apiKey: string;
    /** 激活时自动连接 Gateway（需有效 apiKey） */
    autoConnect: boolean;
    temperature: number;
    maxContextLength: number;
    enableAutocomplete: boolean;
    autocompleteDelay: number;
    /** Max seconds to wait for chat.send final reply; refreshed while Gateway sends in-progress chat events. */
    chatResponseTimeoutSeconds: number;
    maxSelectedChars: number;
    maxWorkspaceFilesInPrompt: number;
    maxAttachedFileChars: number;
    maxAttachedFilesPerMessage: number;
    maxSearchScanFiles: number;
    maxSearchCharsPerHit: number;
    maxSearchTotalChars: number;
}

export class ConfigManager {
    private configChangeListeners: Array<() => void> = [];

    constructor(private context: vscode.ExtensionContext) {}

    get<K extends keyof OpenClawConfig>(key: K): OpenClawConfig[K] {
        const config = vscode.workspace.getConfiguration('openclaw');
        return config.get(key) as OpenClawConfig[K];
    }

    async set<K extends keyof OpenClawConfig>(key: K, value: OpenClawConfig[K]): Promise<void> {
        const config = vscode.workspace.getConfiguration('openclaw');
        await config.update(key, value, vscode.ConfigurationTarget.Global);
        this.notifyConfigChanged();
    }

    onConfigChanged(listener: () => void): void {
        this.configChangeListeners.push(listener);
    }

    private notifyConfigChanged(): void {
        this.configChangeListeners.forEach(listener => listener());
    }

    getGlobalState<T>(key: string): T | undefined {
        return this.context.globalState.get(key);
    }

    async setGlobalState<T>(key: string, value: T): Promise<void> {
        await this.context.globalState.update(key, value);
    }

    async deleteGlobalState(key: string): Promise<void> {
        await this.context.globalState.update(key, undefined);
    }

    getWorkspaceState<T>(key: string): T | undefined {
        return this.context.workspaceState.get(key);
    }

    async setWorkspaceState<T>(key: string, value: T): Promise<void> {
        await this.context.workspaceState.update(key, value);
    }

    async deleteWorkspaceState(key: string): Promise<void> {
        await this.context.workspaceState.update(key, undefined);
    }

    async getSecret(key: string): Promise<string | undefined> {
        return this.context.secrets.get(key);
    }

    async setSecret(key: string, value: string): Promise<void> {
        await this.context.secrets.store(key, value);
    }
}