/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as http from 'http';
import * as https from 'https';
import { URL } from 'url';
import * as vscode from 'vscode';

const AUTH_TYPE = 'cortex';
const SESSION_SECRET_KEY = 'cortex.session';
const DEFAULT_SITE_URL = 'https://cortexai.cc.cd';
const CALLBACK_PATH = '/callback';
const SIGN_IN_TIMEOUT_MS = 5 * 60 * 1000;

interface PlatformConfig {
	readonly siteUrl: string;
	readonly apiBase: string;
	readonly supabaseUrl: string;
	readonly supabaseAnonKey: string;
}

interface StoredSession {
	readonly accessToken: string;
	readonly refreshToken: string;
	readonly expiresAt: number;
}

interface Profile {
	readonly id: string;
	readonly email?: string | null;
	readonly name?: string | null;
	readonly provider?: string | null;
	readonly error?: string;
}

interface ChatResponse {
	readonly choices?: { message?: { content?: string } }[];
	readonly error?: string;
	readonly detail?: string;
}

interface TokenResponse {
	readonly access_token?: string;
	readonly refresh_token?: string;
	readonly expires_at?: number;
	readonly expires_in?: number;
	readonly error_description?: string;
}

interface RequestInit {
	readonly method?: string;
	readonly headers?: Record<string, string>;
	readonly body?: unknown;
}

function requestJson<T>(url: string, init: RequestInit = {}): Promise<{ status: number; body: T }> {
	return new Promise((resolve, reject) => {
		const target = new URL(url);
		const payload = init.body === undefined ? undefined : JSON.stringify(init.body);
		const headers: Record<string, string> = { ...(init.headers ?? {}) };
		if (payload) {
			headers['Content-Type'] = 'application/json';
			headers['Content-Length'] = String(Buffer.byteLength(payload));
		}

		const transport = target.protocol === 'http:' ? http : https;
		const request = transport.request(
			{
				protocol: target.protocol,
				hostname: target.hostname,
				port: target.port || undefined,
				path: `${target.pathname}${target.search}`,
				method: init.method ?? 'GET',
				headers
			},
			response => {
				const chunks: Buffer[] = [];
				response.on('data', chunk => chunks.push(chunk as Buffer));
				response.on('end', () => {
					const text = Buffer.concat(chunks).toString('utf8');
					let body: unknown = text;
					try {
						body = text ? JSON.parse(text) : undefined;
					} catch {
						// non-JSON response, keep the raw text
					}
					resolve({ status: response.statusCode ?? 0, body: body as T });
				});
			}
		);

		request.on('error', reject);
		request.setTimeout(60_000, () => request.destroy(new Error('Cortex request timed out.')));
		if (payload) {
			request.write(payload);
		}
		request.end();
	});
}

class CortexAccount implements vscode.AuthenticationProvider, vscode.Disposable {

	private readonly changeEmitter = new vscode.EventEmitter<vscode.AuthenticationProviderAuthenticationSessionsChangeEvent>();
	readonly onDidChangeSessions = this.changeEmitter.event;

	private cachedConfig: PlatformConfig | undefined;
	private cachedSession: StoredSession | undefined;

	constructor(private readonly context: vscode.ExtensionContext) { }

	dispose(): void {
		this.changeEmitter.dispose();
	}

	get siteUrl(): string {
		const configured = vscode.workspace.getConfiguration('cortex').get<string>('siteUrl') ?? DEFAULT_SITE_URL;
		return configured.replace(/\/+$/, '');
	}

	async config(): Promise<PlatformConfig> {
		if (this.cachedConfig) {
			return this.cachedConfig;
		}
		const res = await requestJson<{ supabaseUrl?: string; supabaseAnonKey?: string }>(`${this.siteUrl}/api/editor/config`);
		if (res.status !== 200 || !res.body?.supabaseUrl || !res.body?.supabaseAnonKey) {
			throw new Error(`Cortex is not reachable at ${this.siteUrl} (HTTP ${res.status}).`);
		}
		this.cachedConfig = {
			siteUrl: this.siteUrl,
			apiBase: `${this.siteUrl}/api`,
			supabaseUrl: res.body.supabaseUrl.replace(/\/+$/, ''),
			supabaseAnonKey: res.body.supabaseAnonKey
		};
		return this.cachedConfig;
	}

	async getSessions(_scopes: readonly string[] | undefined, _options: vscode.AuthenticationProviderSessionOptions): Promise<vscode.AuthenticationSession[]> {
		const stored = this.cachedSession ?? await this.load();
		if (!stored) {
			return [];
		}
		const fresh = await this.refreshIfExpired(stored);
		const profile = await this.profile(fresh).catch(() => undefined);
		return [this.toAuthenticationSession(fresh, profile)];
	}

	async createSession(_scopes?: readonly string[]): Promise<vscode.AuthenticationSession> {
		return this.toAuthenticationSession(await this.signIn());
	}

	async removeSession(_sessionId?: string): Promise<void> {
		const stored = this.cachedSession ?? await this.load();
		await this.store(undefined);
		if (stored) {
			this.changeEmitter.fire({ added: [], removed: [this.toAuthenticationSession(stored)], changed: [] });
		}
	}

	async session(createIfNone: boolean): Promise<StoredSession> {
		const stored = this.cachedSession ?? await this.load();
		if (!stored) {
			if (!createIfNone) {
				throw new Error('Not signed in to Cortex.');
			}
			return this.signIn();
		}
		return this.refreshIfExpired(stored);
	}

	async profile(session: StoredSession): Promise<Profile> {
		const config = await this.config();
		const res = await requestJson<Profile>(`${config.apiBase}/me`, {
			headers: { Authorization: `Bearer ${session.accessToken}` }
		});
		if (res.status !== 200) {
			throw new Error(res.body?.error ?? `Cortex answered HTTP ${res.status}.`);
		}
		return res.body;
	}

	async chat(prompt: string): Promise<string> {
		const session = await this.session(true);
		const config = await this.config();
		const res = await requestJson<ChatResponse>(`${config.apiBase}/ai/chat`, {
			method: 'POST',
			headers: { Authorization: `Bearer ${session.accessToken}` },
			body: { messages: [{ role: 'user', content: prompt }], max_tokens: 512 }
		});
		if (res.status !== 200) {
			throw new Error(res.body?.detail ?? res.body?.error ?? `Cortex answered HTTP ${res.status}.`);
		}
		return res.body?.choices?.[0]?.message?.content?.trim() ?? '';
	}

	private toAuthenticationSession(session: StoredSession, profile?: Profile): vscode.AuthenticationSession {
		const id = profile?.id ?? 'cortex';
		const label = profile?.name ?? profile?.email ?? 'Cortex account';
		return { id, accessToken: session.accessToken, account: { id, label }, scopes: [] };
	}

	private async load(): Promise<StoredSession | undefined> {
		const raw = await this.context.secrets.get(SESSION_SECRET_KEY);
		if (!raw) {
			return undefined;
		}
		try {
			return JSON.parse(raw) as StoredSession;
		} catch {
			return undefined;
		}
	}

	private async store(session: StoredSession | undefined): Promise<void> {
		this.cachedSession = session;
		if (session) {
			await this.context.secrets.store(SESSION_SECRET_KEY, JSON.stringify(session));
		} else {
			await this.context.secrets.delete(SESSION_SECRET_KEY);
		}
	}

	private async refreshIfExpired(session: StoredSession): Promise<StoredSession> {
		if (session.expiresAt - 60_000 > Date.now()) {
			return session;
		}
		const config = await this.config();
		const res = await requestJson<TokenResponse>(`${config.supabaseUrl}/auth/v1/token?grant_type=refresh_token`, {
			method: 'POST',
			headers: { apikey: config.supabaseAnonKey },
			body: { refresh_token: session.refreshToken }
		});
		if (res.status !== 200 || !res.body?.access_token) {
			await this.store(undefined);
			throw new Error('Your Cortex session expired. Run "Cortex: Sign In" again.');
		}
		const next: StoredSession = {
			accessToken: res.body.access_token,
			refreshToken: res.body.refresh_token ?? session.refreshToken,
			expiresAt: (res.body.expires_at ?? Math.floor(Date.now() / 1000) + (res.body.expires_in ?? 3600)) * 1000
		};
		await this.store(next);
		return next;
	}

	private async signIn(): Promise<StoredSession> {
		const config = await this.config();
		const server = http.createServer();
		await new Promise<void>((resolve, reject) => {
			server.once('error', reject);
			server.listen(0, '127.0.0.1', () => resolve());
		});

		const address = server.address();
		if (!address || typeof address === 'string') {
			server.close();
			throw new Error('Could not start the Cortex sign-in listener.');
		}

		const redirectUri = `http://127.0.0.1:${address.port}${CALLBACK_PATH}`;
		const signInUrl = `${config.siteUrl}/editor/connect?redirect_uri=${encodeURIComponent(redirectUri)}`;

		try {
			const session = await new Promise<StoredSession>((resolve, reject) => {
				const timer = setTimeout(() => reject(new Error('Cortex sign-in timed out.')), SIGN_IN_TIMEOUT_MS);

				server.on('request', (request, response) => {
					const requestUrl = new URL(request.url ?? '/', redirectUri);
					if (requestUrl.pathname !== CALLBACK_PATH) {
						response.writeHead(404).end();
						return;
					}
					clearTimeout(timer);
					response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
					response.end('<!doctype html><meta charset="utf-8"><title>Cortex</title><body style="font-family:system-ui,sans-serif;padding:3rem;text-align:center"><h2>Cortex IDE is connected</h2><p>You can close this tab and return to the editor.</p></body>');

					const accessToken = requestUrl.searchParams.get('access_token');
					const refreshToken = requestUrl.searchParams.get('refresh_token');
					const expiresAt = Number(requestUrl.searchParams.get('expires_at') ?? 0);
					if (!accessToken || !refreshToken) {
						reject(new Error('Cortex did not return a session.'));
						return;
					}
					resolve({
						accessToken,
						refreshToken,
						expiresAt: expiresAt > 0 ? expiresAt * 1000 : Date.now() + 3_600_000
					});
				});

				void vscode.env.openExternal(vscode.Uri.parse(signInUrl)).then(opened => {
					if (!opened) {
						reject(new Error('Could not open the browser for Cortex sign-in.'));
					}
				});
			});

			await this.store(session);
			const profile = await this.profile(session).catch(() => undefined);
			this.changeEmitter.fire({ added: [this.toAuthenticationSession(session, profile)], removed: [], changed: [] });
			return session;
		} finally {
			server.close();
		}
	}
}

async function updateStatusBar(account: CortexAccount, item: vscode.StatusBarItem): Promise<void> {
	const sessions = await account.getSessions(undefined, {});
	item.text = sessions.length > 0 ? `$(account) ${sessions[0].account.label}` : '$(account) Cortex';
}

export function activate(context: vscode.ExtensionContext): void {
	const account = new CortexAccount(context);
	const statusBar = vscode.window.createStatusBarItem('cortex.status', vscode.StatusBarAlignment.Right, 100);
	statusBar.command = 'cortex.status';
	statusBar.tooltip = 'Cortex account';
	statusBar.text = '$(account) Cortex';
	statusBar.show();

	context.subscriptions.push(
		account,
		statusBar,
		vscode.authentication.registerAuthenticationProvider(AUTH_TYPE, 'Cortex', account, { supportsMultipleAccounts: false }),
		vscode.commands.registerCommand('cortex.signIn', async () => {
			try {
				const session = await account.createSession();
				statusBar.text = `$(account) ${session.account.label}`;
				vscode.window.showInformationMessage(`Signed in to Cortex as ${session.account.label}.`);
			} catch (error) {
				vscode.window.showErrorMessage(`Cortex: ${(error as Error).message}`);
			}
		}),
		vscode.commands.registerCommand('cortex.signOut', async () => {
			await account.removeSession();
			statusBar.text = '$(account) Cortex';
			vscode.window.showInformationMessage('Signed out of Cortex.');
		}),
		vscode.commands.registerCommand('cortex.status', async () => {
			try {
				const profile = await account.profile(await account.session(true));
				vscode.window.showInformationMessage(`Cortex: ${profile.name ?? profile.email ?? profile.id} (${profile.provider ?? 'cortex'})`);
			} catch (error) {
				vscode.window.showErrorMessage(`Cortex: ${(error as Error).message}`);
			}
		}),
		vscode.commands.registerCommand('cortex.chat', async () => {
			const prompt = await vscode.window.showInputBox({ prompt: 'Ask Cortex', placeHolder: 'Explain the selected code…' });
			if (!prompt) {
				return;
			}
			try {
				const answer = await vscode.window.withProgress(
					{ location: vscode.ProgressLocation.Notification, title: 'Cortex is thinking…' },
					() => account.chat(prompt)
				);
				const document = await vscode.workspace.openTextDocument({ content: answer, language: 'markdown' });
				await vscode.window.showTextDocument(document, { preview: false });
			} catch (error) {
				vscode.window.showErrorMessage(`Cortex: ${(error as Error).message}`);
			}
		})
	);

	updateStatusBar(account, statusBar).catch(() => { /* signed out or offline */ });
}
