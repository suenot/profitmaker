/**
 * Release version of Profitmaker. The root package.json is the one version
 * source of the monorepo; package manifests keep their own versions.
 */
import rootPkg from '../../../package.json';

export const RELEASE_VERSION: string = rootPkg.version;
