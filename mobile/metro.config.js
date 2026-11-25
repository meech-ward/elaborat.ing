/* eslint-disable @typescript-eslint/no-require-imports -- Expo loads this Metro configuration as CommonJS. */
const path = require("node:path")
const { getDefaultConfig } = require("expo/metro-config")

const config = getDefaultConfig(__dirname)
config.watchFolders = [...config.watchFolders, path.resolve(__dirname, "../shared")]
module.exports = config
