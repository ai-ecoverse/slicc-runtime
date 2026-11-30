#!/usr/bin/env node
import { main } from '../src/bundle.mjs';

process.exitCode = main(process.argv.slice(2));
