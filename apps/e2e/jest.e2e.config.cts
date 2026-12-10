/**
 * The end-to-end test of the Compose stack (plan row 3.11). Named so that
 * Nx's Jest plugin does not make a "test" target of it: it runs only as
 * `nx run e2e:e2e`, which builds the apps first.
 */
module.exports = {
  displayName: 'e2e',
  preset: '../../jest.preset.js',
  testEnvironment: 'node',
  transform: {
    '^.+\\.[tj]s$': ['ts-jest', { tsconfig: '<rootDir>/tsconfig.e2e.json' }],
  },
  moduleFileExtensions: ['ts', 'js'],
  testMatch: ['<rootDir>/src/**/*.e2e.ts'],
  // Building the images and starting the stack takes minutes.
  testTimeout: 60_000,
};
