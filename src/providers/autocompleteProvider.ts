import * as vscode from 'vscode';
import { OpenClawService, AutocompleteRequest } from '../services/openclawService';

export class AutocompleteProvider implements vscode.InlineCompletionItemProvider {
    private lastRequestTime = 0;
    private requestDelay = 300; // 300ms delay

    constructor(private openClawService: OpenClawService) {}

    async provideInlineCompletionItems(
        document: vscode.TextDocument,
        position: vscode.Position,
        context: vscode.InlineCompletionContext,
        token: vscode.CancellationToken
    ): Promise<vscode.InlineCompletionItem[]> {
        
        // Check if autocomplete is enabled
        const config = vscode.workspace.getConfiguration('openclaw');
        if (!config.get('enableAutocomplete')) {
            return [];
        }

        // Check if we're connected
        if (!this.openClawService.getConnectionStatus()) {
            return [];
        }

        // Implement throttling
        const now = Date.now();
        if (now - this.lastRequestTime < this.requestDelay) {
            return [];
        }
        this.lastRequestTime = now;

        try {
            // Get current code context
            const currentCode = document.getText();
            const cursorPosition = document.offsetAt(position);
            const fileType = document.languageId;

            const request: AutocompleteRequest = {
                currentCode,
                cursorPosition,
                fileType,
                timeout: 500
            };

            const response = await this.openClawService.sendAutocompleteRequest(request);

            if (response.completionText && response.confidence > 0.5) {
                const completionItem = new vscode.InlineCompletionItem(
                    response.completionText,
                    new vscode.Range(position, position)
                );

                // Add metadata for UI
                completionItem.command = {
                    title: 'Accept OpenClaw Suggestion',
                    command: 'editor.action.inlineSuggest.commit'
                };

                return [completionItem];
            }
        } catch (error) {
            console.error('Autocomplete failed:', error);
            // Silently fail - don't show errors to user for autocomplete
        }

        return [];
    }
}