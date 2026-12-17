import type { SettingSection } from './settingsHelpers'

export const EXTRA_SECTIONS: SettingSection[] = [
  {
    id: 'ui',
    label: 'UI & Display',
    fields: [
      {
        key: 'quietStartup',
        type: 'choice',
        label: 'Quiet Startup',
        description:
          "Startup output in Pi's terminal UI. The --verbose CLI flag overrides this for one launch.",
        options: [
          {
            value: false,
            label: 'Full startup',
            help: 'Show the Pi header (logo, version, key hints), model scope, and loaded resources. Pi default.',
          },
          {
            value: 'header',
            label: 'Header only',
            help: 'Keep the Pi header; hide the model scope line and loaded resources.',
          },
          {
            value: true,
            label: 'Quiet',
            help: 'Hide the Pi header, model scope line, and loaded resources.',
          },
        ],
        default: false,
      },
      {
        key: 'doubleEscapeAction',
        type: 'select',
        label: 'Double Escape Action',
        description: 'Action triggered when you press Escape twice',
        options: ['tree', 'fork', 'none'],
        default: 'tree',
      },
      {
        key: 'collapseChangelog',
        type: 'boolean',
        label: 'Collapse Changelog',
        description: 'Show condensed changelog after Pi updates',
        default: false,
      },
      {
        key: 'warnings.anthropicExtraUsage',
        type: 'boolean',
        label: 'Anthropic Usage Warning',
        description: 'Warn when subscription auth may trigger paid extra usage',
        default: true,
      },
    ],
  },
  {
    id: 'terminal',
    label: 'Terminal & Images',
    fields: [
      {
        key: 'terminal.showImages',
        type: 'boolean',
        label: 'Show Terminal Images',
        description: 'Render inline images in terminal output when the terminal supports it',
        default: true,
      },
      {
        key: 'terminal.imageWidthCells',
        type: 'number',
        label: 'Image Width (cells)',
        description: 'Preferred image width in terminal cells',
        default: 60,
        min: 10,
        max: 300,
        step: 1,
      },
      {
        key: 'images.autoResize',
        type: 'boolean',
        label: 'Auto-Resize Images',
        description: 'Scale images down to 2000×2000 before sending to the LLM',
        default: true,
      },
      {
        key: 'images.blockImages',
        type: 'boolean',
        label: 'Block All Images',
        description: 'Prevent images from being sent to the LLM entirely',
        default: false,
      },
    ],
  },
  {
    id: 'shell',
    label: 'Shell',
    fields: [
      {
        key: 'shellPath',
        type: 'string',
        label: 'Shell Path',
        description: 'Custom shell binary path — leave blank to use the system default',
        placeholder: '/bin/zsh',
        default: '',
      },
      {
        key: 'shellCommandPrefix',
        type: 'string',
        label: 'Command Prefix',
        description: 'Prefix prepended to every bash command Pi executes',
        placeholder: 'shopt -s expand_aliases',
        default: '',
      },
    ],
  },
  {
    id: 'sessions',
    label: 'Sessions & Model Cycling',
    fields: [
      {
        key: 'sessionDir',
        type: 'string',
        label: 'Session Directory',
        description:
          'Directory where Pi session files are stored — accepts ~, absolute, or relative paths',
        placeholder: '~/.pi/agent/sessions',
        default: '',
      },
      {
        key: 'enabledModels',
        type: 'string-array',
        label: 'Model Cycling Patterns',
        description: 'Glob patterns for Ctrl+P model cycling, e.g. claude-*, gpt-4o',
        placeholder: 'claude-*',
      },
    ],
  },
  {
    id: 'resources',
    label: 'Resources',
    fields: [
      {
        key: 'packages',
        type: 'string-array',
        label: 'Pi Packages',
        description:
          'Pi package sources loaded by the SDK. MCP support appears only when supplied by an installed Pi package or extension; it is not a built-in OpenPi/Pi core feature.',
        placeholder: 'npm:@scope/pi-package',
      },
      {
        key: 'extensions',
        type: 'string-array',
        label: 'Extension Paths',
        description:
          'Additional Pi extension entrypoints. Extensions execute with full Node permissions and are governed by workspace trust.',
        placeholder: './.pi/extensions/my-extension.ts',
      },
      {
        key: 'enableSkillCommands',
        type: 'boolean',
        label: 'Skill Slash Commands',
        description: 'Register discovered skills as /skill:name commands',
        default: true,
      },
    ],
  },
]
