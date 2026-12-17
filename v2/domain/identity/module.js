import { defineModule } from '../../core/module.js';
import * as constants from './constants.js';
import * as classification from './classification.js';
import * as resolution from './resolution.js';
import * as merge from './merge.js';
import * as knowledge from './knowledge.js';

export function createEntityIdentityModule() {
    return defineModule({
        id: 'domain.identity',
        layer: 'domain',
        version: '2.0.0',
        description: 'Entity identity, classification, matching, merging and redirects',
        dependencies: ['domain.canonical'],
        provides: ['domain.identity'],
        requires: ['domain.canonical'],
        init(ctx) {
            ctx.provide('domain.identity', {
                ...constants,
                ...classification,
                ...resolution,
                ...merge,
                ...knowledge,
            });
        },
    });
}
