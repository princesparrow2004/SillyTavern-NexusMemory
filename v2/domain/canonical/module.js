import { defineModule } from '../../core/module.js';
import * as constants from './constants.js';
import * as schemas from './schemas.js';
import * as model from './model.js';
import * as migrations from './migrations.js';

export function createCanonicalModelModule() {
    return defineModule({
        id: 'domain.canonical',
        layer: 'domain',
        version: '2.0.0',
        description: 'Canonical story-data model, validation and migrations',
        provides: ['domain.canonical'],
        init(ctx) {
            ctx.provide('domain.canonical', {
                ...constants,
                ...schemas,
                ...model,
                ...migrations,
            });
        },
    });
}
