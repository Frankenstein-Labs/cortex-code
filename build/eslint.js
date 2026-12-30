/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

const es = require('event-stream');
const vfs = require('vinyl-fs');
const { eslintFilter } = require('./filters');

// The fork inherits warnings from the PearAI sources (hardcoded UI text flagged by
// local/code-no-unexternalized-strings, plus import-pattern and style nits). Errors
// fail the build; warnings are ratcheted against this baseline so new ones cannot be
// added without either fixing them or lowering the number.
const MAX_WARNINGS = 387;

function eslint() {
	const eslint = require('./gulp-eslint');
	return vfs
		.src(eslintFilter, { base: '.', follow: true, allowEmpty: true })
		.pipe(
			eslint((results) => {
				console.log(`eslint: ${results.errorCount} error(s), ${results.warningCount} warning(s) (baseline ${MAX_WARNINGS})`);

				if (results.errorCount > 0) {
					throw new Error(`eslint failed with ${results.errorCount} error(s)`);
				}

				if (results.warningCount > MAX_WARNINGS) {
					throw new Error(`eslint warnings grew to ${results.warningCount} (baseline ${MAX_WARNINGS})`);
				}
			})
		).pipe(es.through(function () { /* noop, important for the stream to end */ }));
}

if (require.main === module) {
	eslint().on('error', (err) => {
		console.error();
		console.error(err);
		process.exit(1);
	});
}
