# Reading pages in ShawarmaAgent

`BrowserTools` is the content of a modal window. Pass `chatId` and `onInsert(fragment)`. The handler must **append** the fragment to the current draft without sending a message. Switching chats or unmounting resets the reading state. The component does not write documents to storage and does not call the app API. After insertion, the chat's own storage and sending rules apply.

1. Open a saved HTML, TXT, or Markdown file, or paste text (for markup, enable "Parse as HTML"). UTF-8 encoding, up to 1 MiB. Markdown is read as text.
2. Review the text, headings, and links. In the CSS section, enter e.g. `article p` or `h2, .lead` and click "Extract". The text of matched elements is extracted, not attribute values. The selection is kept when switching sections; identical fragments are counted once.
3. Mark fragments and click "To draft". The source and excerpts are passed as JSON marked as untrusted data (up to 12,000 characters including the framing). This is not protection against every model manipulation. Check the excerpts, file names, URL parameters, and total draft length before sending.

## Limits

HTML is parsed inside an inactive `template` of a separate document. Nodes are not mounted, scripts are not executed, and page resources are not requested. React shows only strings; links are not active. Relative links in a file stay relative; for an article, addresses resolve against the request URL, not `<base>`. The link list is data, not a list of verified sites.

This is not a visual browser: there is no style computation, dynamic content, or exact whitespace reproduction. Invisible text and gaps are possible. CSS applies to the cleaned fragment without the `html`/`body` shell. Word counting is approximate. Limits: 20,000 elements, 160 selector characters, 500 matches, up to 1,048,576 result characters. Parsing and search are synchronous; complex documents may slow down the interface.

## Optional HTTPS

Only via the "Read article" button does the browser make a direct GET (`mode: cors`, `credentials: omit`, `redirect: error`, `referrerPolicy: no-referrer`, `cache: no-store`). The timeout is 15 s. Only `text/html`, `text/plain`, `text/markdown`. The external site sees the IP and the requested URL and may see the app Origin. No proxy, no server-side CORS bypass, and no retries on failure. Even an allowed site may not support CORS: in that case, save the page manually.

Only the exact names `ru.wikipedia.org`, `en.wikipedia.org`, `developer.mozilla.org`, `raw.githubusercontent.com` on the standard HTTPS port are allowed. Addresses with credentials, local names, any IP literals, arbitrary domains, and the app's own origin are rejected. Browser JavaScript cannot verify the actual IP after DNS resolution. On a network with DNS spoofing or internal routing, use only a file or paste; strict IP-level isolation requires a network policy outside the app.
