import stylisticJs from '@stylistic/eslint-plugin'
import jsdoc from 'eslint-plugin-jsdoc'
import html from 'eslint-plugin-html'

const COMPONENT_SERVICE_ROOTS = new Set([
  'chat', 'auth', 'crypto', 'preferences', 'storeActions', 'secureStorage', 'i18n',
  'router', 'platform', 'socket', 'push', 'bot', 'call', 'p2p', 'outbox',
  'notificationRouter', 'lifecycle', 'capabilities', 'settings', 'blocked',
  'biometrics', 'speech', 'floating', 'icons', 'pickers', 'sync', 'turn',
  'command', 'kt', 'security', 'capsule', 'extensions'
])

const localCustomRules = {
  rules: {
    'no-optional-guaranteed-context': {
      meta: {
        type: 'problem',
        docs: { description: 'Disallow optional chaining on guaranteed plugin/framework services.' },
        schema: [],
        messages: {
          noOptional:
            'Do not optional-chain guaranteed context/service "{{root}}". Missing services are wiring errors; guard nullable results or optional data instead, or add an inline disable with a reason if absence is documented.'
        }
      },
      create (context) {
        const filename = context.filename.replaceAll('\\', '/')
        const isPlugin = /packages\/app\/src\/plugins\//.test(filename)
        const isHostServices = /packages\/app\/src\/lib\/extensions\/host-services\.js$/.test(filename)
        const isComponent = /packages\/app\/src\/(extensions|components)\//.test(filename)
        if (!isPlugin && !isHostServices && !isComponent) return {}
        const roots = new Set(['instanceContext', 'pluginContext', '_pluginContext'])
        if (isPlugin || isHostServices || isComponent) roots.add('ctx')
        if (isComponent) {
          for (const name of COMPONENT_SERVICE_ROOTS) roots.add(name)
        }

        const unwrap = (node) => {
          let current = node
          while (current && (current.type === 'ChainExpression' || current.type === 'TSNonNullExpression')) {
            current = current.expression ?? current.argument
          }
          return current
        }
        const chainRoot = (node) => {
          let current = unwrap(node)
          while (current) {
            if (current.type === 'Identifier') return current.name
            if (current.type === 'MemberExpression') {
              if (current.optional) return null
              current = unwrap(current.object)
              continue
            }
            if (current.type === 'CallExpression') return null
            return null
          }
          return null
        }
        const reportIfGuaranteed = (node, chainStart) => {
          const root = chainRoot(chainStart)
          if (root && roots.has(root)) {
            context.report({ node, messageId: 'noOptional', data: { root } })
          }
        }
        return {
          MemberExpression (node) {
            if (!node.optional) return
            reportIfGuaranteed(node, node.object)
          },
          CallExpression (node) {
            if (!node.optional) return
            reportIfGuaranteed(node, node.callee)
          }
        }
      }
    },
    'no-restricted-comment-patterns': {
      create (context) {
        return {
          Program () {
            const sourceCode = context.sourceCode || context.getSourceCode()
            const comments = sourceCode.getAllComments()
            const separatorRegex = /^\s*---[\s\S]*---\s*$/
            const numberedRegex = /^\s*\d+\.\s/

            for (let i = 0; i < comments.length; i++) {
              const comment = comments[i]

              if (comment.type === 'Line') {
                const text = comment.value

                if (text.trim().startsWith('eslint-')) {
                  continue
                }

                if (separatorRegex.test(text)) {
                  context.report({
                    loc: comment.loc,
                    message: 'Avoid using "---" separator comments.'
                  })
                } else if (numberedRegex.test(text)) {
                  context.report({
                    loc: comment.loc,
                    message: 'Avoid using numbered step comments.'
                  })
                }

                if (i < comments.length - 1) {
                  const nextComment = comments[i + 1]
                  if (
                    nextComment.type === 'Line' &&
                    nextComment.loc.start.line === comment.loc.end.line + 1
                  ) {
                    context.report({
                      loc: nextComment.loc,
                      message: 'Do not stack single-line comments. Condense into a single line or use a block comment.'
                    })
                  }
                }
              }
            }
          }
        }
      }
    }
  }
}

export default [
  {
    files: ['**/*.html', '**/*.js'],
    plugins: {
      '@stylistic/js': stylisticJs,
      jsdoc,
      html,
      localCustomRules
    },
    settings: {
      jsdoc: {
        exemptDestructuredRootsFromChecks: true
      }
    },
    rules: {
      'localCustomRules/no-restricted-comment-patterns': 'error',
      'localCustomRules/no-optional-guaranteed-context': 'error',

      'no-unused-vars': ['error', {
        argsIgnorePattern: '^_',
        varsIgnorePattern: '^_',
        caughtErrorsIgnorePattern: '^_'
      }],
      'jsdoc/check-param-names': 'error',
      'no-inline-comments': 'error',
      curly: ['error', 'all'],
      'no-nested-ternary': 'error',
      'no-restricted-syntax': [
        'error',
        {
          selector: 'ChainExpression MemberExpression[optional=true] > MemberExpression[optional=true] > MemberExpression[optional=true]',
          message: 'Avoid deep optional chaining. Validate data existence earlier using standard if statements.'
        }
      ],
      'jsdoc/require-jsdoc': [
        'error',
        {
          publicOnly: true,
          require: {
            FunctionDeclaration: true,
            MethodDefinition: true,
            ClassDeclaration: true,
            ArrowFunctionExpression: true,
            FunctionExpression: true
          }
        }
      ],
      'jsdoc/check-tag-names': [
        'warn',
        {
          definedTags: [
            'note',
            'overload',
            'query-parameters',
            'returns-error',
            'returns-response',
            'returns-success',
            'supported-operators',
            'supported-values'
          ]
        }
      ],
      'jsdoc/require-param-description': 'error',
      'jsdoc/require-hyphen-before-param-description': ['error', 'always'],
      'jsdoc/require-param-type': 'error',
      'jsdoc/check-syntax': 'error',
      'jsdoc/no-undefined-types': [
        'error',
        {
          definedTypes: [
            'AbortController',
            'AbortSignal',
            'Blob',
            'Buffer',
            'DOMHighResTimeStamp',
            'Element',
            'File',
            'FormData',
            'HTMLCanvasElement',
            'HTMLCollection',
            'HTMLElement',
            'HTMLFormElement',
            'HTMLFormControlsCollection',
            'HTMLCanvasElement',
            'HTMLImageElement',
            'Node',
            'NodeJS',
            'ReadableStream',
            'Request',
            'RequestInit',
            'URL',
            'Response',
            'S',
            'Capability',
            'Mode',
            'SettingKind',
            'ArgKind',
            'LogLevel',
            'Avatar',
            'RoomRef',
            'MessageRef',
            'AttachmentRef',
            'SettingDecl',
            'SettingValue',
            'SettingsDecl',
            'ArgDecl',
            'ArgValue',
            'ArgOf',
            'ArgsReader',
            'CommandResult',
            'WebhookTrigger',
            'ScheduleTrigger',
            'TriggerDecl',
            'SettingsStore',
            'StorageStore',
            'RoomsStore',
            'PostOptions',
            'ReplyOptions',
            'LocalOptions',
            'BotCtx',
            'MessageDataMember',
            'MessageDataObserver',
            'MessageDataDeleted',
            'MessageEvent',
            'HandlerMap',
            'CommandDecl',
            'BotConfig',
            'Bot'
          ]
        }
      ],
      '@stylistic/js/curly-newline': ['error', 'always'],
      '@stylistic/js/indent': [
        'error', 2, {
          SwitchCase: 1,
          VariableDeclarator: 1,
          outerIIFEBody: 1,
          MemberExpression: 1,
          FunctionExpression: {
            body: 1,
            parameters: 1
          },
          CallExpression: {
            arguments: 1
          },
          ArrayExpression: 1,
          ObjectExpression: 1,
          ImportDeclaration: 1,
          flatTernaryExpressions: true,
          ignoreComments: false
        }
      ],
      '@stylistic/js/object-curly-spacing': ['error', 'always'],
      '@stylistic/js/object-property-newline': 'error',
      '@stylistic/js/object-curly-newline': ['error', {
        ObjectExpression: {
          multiline: true,
          consistent: true
        },
        ObjectPattern: {
          multiline: true,
          consistent: true
        },
        ImportDeclaration: {
          multiline: true,
          consistent: true
        },
        ExportDeclaration: {
          multiline: true,
          consistent: true
        }
      }],
      '@stylistic/js/quote-props': ['error', 'as-needed'],
      '@stylistic/js/space-before-function-paren': ['error', 'always'],
      '@stylistic/js/function-call-spacing': ['error', 'never'],
      '@stylistic/js/implicit-arrow-linebreak': ['error', 'beside'],
      '@stylistic/js/eol-last': ['error', 'always'],
      '@stylistic/js/brace-style': [
        'error', '1tbs', {
          allowSingleLine: false
        }
      ],
      '@stylistic/js/semi': ['error', 'never'],
      '@stylistic/js/quotes': [
        'error', 'single', {
          avoidEscape: true,
          allowTemplateLiterals: 'always'
        }
      ],
      '@stylistic/js/comma-dangle': ['error', 'never'],
      '@stylistic/js/comma-spacing': [
        'error', {
          before: false,
          after: true
        }
      ],
      '@stylistic/js/comma-style': ['error', 'last'],
      '@stylistic/js/array-bracket-spacing': ['error', 'never'],
      '@stylistic/js/array-bracket-newline': ['error', 'consistent'],
      '@stylistic/js/array-element-newline': ['error', 'consistent'],
      '@stylistic/js/computed-property-spacing': ['error', 'never'],
      '@stylistic/js/no-mixed-operators': [
        'error',
        {
          groups: [
            [
              '+', '-', '*', '/', '%', '**'
            ],
            [
              '&', '|', '^', '~', '<<', '>>', '>>>'
            ],
            [
              '==', '!=', '===', '!==', '>', '>=', '<', '<='
            ],
            ['&&', '||'],
            ['in', 'instanceof']
          ],
          allowSamePrecedence: false
        }
      ],
      '@stylistic/js/key-spacing': [
        'error', {
          mode: 'strict'
        }
      ],
      '@stylistic/js/no-trailing-spaces': 'error',
      '@stylistic/js/no-multi-spaces': 'error',
      '@stylistic/js/no-confusing-arrow': 'error'
    }
  },
  {
    ignores: [
      '**/dist/',
      '**/public/',
      '**/.history/',
      '**/playwright-report/',
      '**/test-results/',
      '**/.coralite/',
      '**/.coralite-testing/',
      '**/.coralite-dev/',
      '**/.coralite-prod/',
      '**/tests/',
      'android/'
    ]
  }
]
