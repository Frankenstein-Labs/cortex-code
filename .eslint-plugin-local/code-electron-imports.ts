/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { TSESTree } from '@typescript-eslint/typescript-estree';
import * as eslint from 'eslint';

const ALLOWED_ELECTRON_IMPORTS = new Set(['net', 'system-preferences']);

function moduleName(node: TSESTree.Identifier | TSESTree.StringLiteral): string {
	return node.type === 'Identifier' ? node.name : node.value;
}

export = new class ElectronImports implements eslint.Rule.RuleModule {
	readonly meta: eslint.Rule.RuleMetaData = {
		type: 'problem',
		docs: {
			description: 'Restrict Electron utility imports to the explicitly supported modules.'
		},
		messages: {
			restricted: 'Only net and system-preferences are allowed to be imported from electron.'
		},
		schema: false
	};

	create(context: eslint.Rule.RuleContext): eslint.Rule.RuleListener {
		return {
			ImportDeclaration: (node) => {
				if (node.source.value !== 'electron') {
					return;
				}

				if (node.specifiers.length === 0) {
					context.report({ node, messageId: 'restricted' });
					return;
				}

				for (const specifier of node.specifiers) {
					if (specifier.type !== 'ImportSpecifier' || !ALLOWED_ELECTRON_IMPORTS.has(moduleName(specifier.imported))) {
						context.report({ node: specifier, messageId: 'restricted' });
					}
				}
			},
			ExportNamedDeclaration: (node) => {
				if (node.source?.value !== 'electron') {
					return;
				}

				if (node.specifiers.length === 0) {
					context.report({ node, messageId: 'restricted' });
					return;
				}

				for (const specifier of node.specifiers) {
					if (!ALLOWED_ELECTRON_IMPORTS.has(moduleName(specifier.local))) {
						context.report({ node: specifier, messageId: 'restricted' });
					}
				}
			},
			ExportAllDeclaration: (node) => {
				if (node.source.value === 'electron') {
					context.report({ node, messageId: 'restricted' });
				}
			}
		};
	}
};
