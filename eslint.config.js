import firebaseRulesPlugin from '@firebase/eslint-plugin-security-rules';

const BROWSER_GLOBALS = {
  AbortController: 'readonly',
  AbortSignal: 'readonly',
  alert: 'readonly',
  atob: 'readonly',
  Blob: 'readonly',
  BroadcastChannel: 'readonly',
  btoa: 'readonly',
  caches: 'readonly',
  cancelAnimationFrame: 'readonly',
  cancelIdleCallback: 'readonly',
  CanvasRenderingContext2D: 'readonly',
  clearInterval: 'readonly',
  clearTimeout: 'readonly',
  ClipboardEvent: 'readonly',
  ClipboardItem: 'readonly',
  CompressionStream: 'readonly',
  confirm: 'readonly',
  console: 'readonly',
  createImageBitmap: 'readonly',
  crypto: 'readonly',
  CSS: 'readonly',
  customElements: 'readonly',
  CustomEvent: 'readonly',
  DataTransfer: 'readonly',
  DecompressionStream: 'readonly',
  devicePixelRatio: 'readonly',
  document: 'readonly',
  DocumentFragment: 'readonly',
  DOMParser: 'readonly',
  DOMRect: 'readonly',
  DragEvent: 'readonly',
  Element: 'readonly',
  ErrorEvent: 'readonly',
  Event: 'readonly',
  EventTarget: 'readonly',
  fetch: 'readonly',
  File: 'readonly',
  FileReader: 'readonly',
  FocusEvent: 'readonly',
  FormData: 'readonly',
  getComputedStyle: 'readonly',
  getSelection: 'readonly',
  globalThis: 'readonly',
  Headers: 'readonly',
  history: 'readonly',
  HTMLButtonElement: 'readonly',
  HTMLCanvasElement: 'readonly',
  HTMLCollection: 'readonly',
  HTMLElement: 'readonly',
  HTMLInputElement: 'readonly',
  HTMLSelectElement: 'readonly',
  HTMLTextAreaElement: 'readonly',
  IDBKeyRange: 'readonly',
  Image: 'readonly',
  ImageData: 'readonly',
  indexedDB: 'readonly',
  InputEvent: 'readonly',
  IntersectionObserver: 'readonly',
  Intl: 'readonly',
  KeyboardEvent: 'readonly',
  localStorage: 'readonly',
  location: 'readonly',
  matchMedia: 'readonly',
  MessageEvent: 'readonly',
  MouseEvent: 'readonly',
  MutationObserver: 'readonly',
  navigator: 'readonly',
  Node: 'readonly',
  NodeFilter: 'readonly',
  NodeList: 'readonly',
  Notification: 'readonly',
  OffscreenCanvas: 'readonly',
  Path2D: 'readonly',
  performance: 'readonly',
  PerformanceObserver: 'readonly',
  PointerEvent: 'readonly',
  PromiseRejectionEvent: 'readonly',
  prompt: 'readonly',
  queueMicrotask: 'readonly',
  Request: 'readonly',
  requestAnimationFrame: 'readonly',
  requestIdleCallback: 'readonly',
  ResizeObserver: 'readonly',
  Response: 'readonly',
  screen: 'readonly',
  scrollBy: 'readonly',
  scrollTo: 'readonly',
  self: 'readonly',
  sessionStorage: 'readonly',
  setInterval: 'readonly',
  setTimeout: 'readonly',
  structuredClone: 'readonly',
  SVGElement: 'readonly',
  TextDecoder: 'readonly',
  TextEncoder: 'readonly',
  TouchEvent: 'readonly',
  URL: 'readonly',
  URLSearchParams: 'readonly',
  visualViewport: 'readonly',
  WheelEvent: 'readonly',
  window: 'readonly'
};

const NODE_GLOBALS = {
  __dirname: 'readonly',
  __filename: 'readonly',
  Buffer: 'readonly',
  clearInterval: 'readonly',
  clearTimeout: 'readonly',
  console: 'readonly',
  crypto: 'readonly',
  globalThis: 'readonly',
  process: 'readonly',
  setInterval: 'readonly',
  setTimeout: 'readonly',
  structuredClone: 'readonly',
  TextDecoder: 'readonly',
  TextEncoder: 'readonly',
  URL: 'readonly',
  URLSearchParams: 'readonly'
};

const CORE_JS_RULES = {
  'no-constant-binary-expression': 'error',
  'no-dupe-args': 'error',
  'no-dupe-keys': 'error',
  'no-duplicate-case': 'error',
  'no-duplicate-imports': 'error',
  'no-func-assign': 'error',
  'no-import-assign': 'error',
  'no-obj-calls': 'error',
  'no-redeclare': 'error',
  'no-self-assign': 'error',
  'no-shadow-restricted-names': 'error',
  'no-undef': 'error',
  'no-unreachable': 'error',
  'no-unsafe-negation': 'error',
  'no-unused-vars': [
    'warn',
    {
      argsIgnorePattern: '^_',
      varsIgnorePattern: '^_',
      caughtErrorsIgnorePattern: '^_'
    }
  ],
  'no-var': 'error',
  eqeqeq: ['warn', 'smart'],
  'prefer-const': ['warn', { destructuring: 'all' }],
  'use-isnan': 'error',
  'valid-typeof': 'error'
};

export default [
  {
    ignores: ['dist/**/*', 'dev-dist/**/*', 'node_modules/**/*', '.playwright-cli/**/*']
  },
  firebaseRulesPlugin.configs['flat/recommended'],
  {
    files: ['src/**/*.js'],
    ignores: ['src/**/*.test.js'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      globals: BROWSER_GLOBALS
    },
    rules: CORE_JS_RULES
  },
  {
    files: ['src/shared/sharing/sharing-helpers.js'],
    languageOptions: {
      globals: {
        Buffer: 'readonly'
      }
    }
  },
  {
    files: ['src/**/*.test.js', 'scripts/**/*.{js,mjs}'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      globals: {
        ...BROWSER_GLOBALS,
        ...NODE_GLOBALS
      }
    },
    rules: CORE_JS_RULES
  }
];

