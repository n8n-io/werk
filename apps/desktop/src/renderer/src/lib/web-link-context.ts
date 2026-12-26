import {createContext, useContext} from 'react';

import {openInSystemBrowser, type OpenWebLink} from './web-links';

/** How links drawn anywhere under the app open. Outside it, in the default browser. */
export const WebLinkContext = createContext<OpenWebLink>(openInSystemBrowser);

export const useOpenWebLink = (): OpenWebLink => useContext(WebLinkContext);
