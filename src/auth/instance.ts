import { config } from '../config.js'
import { GoogleAuth } from './google.js'

/** Single in-memory auth controller for this tab. */
export const googleAuth = new GoogleAuth({ clientId: config.googleClientId })
