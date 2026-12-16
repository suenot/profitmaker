import { installFetchLog } from './requestLog';

// Imported first in main.tsx, so the fetch log is in place before any other
// module runs: the debug widget lists every REST request of the page (#36).
installFetchLog();
