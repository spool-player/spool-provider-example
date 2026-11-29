// SPDX-License-Identifier: 0BSD
import { test } from 'node:test';
import { cases } from './contract.mjs';

for (const [name, run] of Object.entries(cases))
    test(name, run);
