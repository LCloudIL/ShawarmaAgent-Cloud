# Missions · owner UI

From the chat field with plain text up to 4,000 characters, no attachments, and no schedule, click **"Open as mission"**. For a new conversation, an empty chat is created. The original draft is kept until the mission is created. Documents can be chosen inside it. Alternative: in an existing chat, open "Missions". The list at the top switches between this chat's tasks. If there is an unfinished mission, the panel shows it first. For a new run, click "+" or choose "New mission".

1. Describe the goal (up to 4000 characters). If needed, select up to three documents from "Files". The sources are read-only. By default, the mission is text-only. If Linux or the public browser is needed, select them at creation. Selecting a tool allows the model to **propose** an action, but not to run it.
2. Check the pinned model and allow data transfer and spending. A mission gets **1 request for the plan, up to 6 for work steps, and at most 1 for adjustment**. The overall limit is **10 requests including manual retries**, not 10 retries. The monetary cost depends on the provider. Changing the document, tool, or model selection resets consent.
3. Click "Start mission". First the model proposes a plan. Check the order, edit the text, and add, move up, move down, or delete steps. The plan must have 1–6 steps of 1–800 characters each; the last step produces the final result. "Approve plan" starts the work.
4. The current step is visible under the indicator. For completed steps, expand "Step N snapshot" to read the reply. Their texts and order cannot be changed. For a finished mission, the panel shows the new Markdown file from the "Files" section.

## How to review and allow an action

At each of steps 1–5, the model may request one selected tool. The last step, even in a short plan, always produces the final result without tools. Tools unavailable on the server cannot be selected.

A proposal is valid for 15 minutes, including while waiting in the queue. If it expires, the profile changes, or the tool is disabled, the server will not perform the stale run.

At the **"Permission needed"** status (`tool_review`), check the proposal and the local time when it expires. The card shows immutable data, not an editor:

- **Linux** — the language, all the code, and the input and output file names. Only the listed read-only copies are passed as input: `doc1.txt`, `doc2.txt`, etc. — the first 8,000 characters of each selected document's preview; `step1.txt`, `step2.txt`, etc. — the first 6,000 characters of previous results. There is no access to the whole disk. Up to 8 seconds, no network, no auto-sync. See the code, output, and available output files in "Studio → Lab → Log" for this chat.
- **Public browser** — the starting URL and the actions in order: command, selector, and value (`""` is an empty string). Only allowed public sites are available. The site sees the requests. Do not allow actions that transmit secrets, personal data, or payment data. For a manual start, check "Start paused" (off by default). After launch, open "Watch browser" and choose "Return to agent" within 90 seconds.

**The model receives the first 6,000 characters of output on the next request.** For a single run, check the consent box and click "Allow once". Each subsequent proposal requires new consent. An expired proposal cannot be allowed. "Reject" pauses the mission without performing the action. To change the task, reject the proposal and adjust the plan, if adjustment is still available.

At the **"Tool running"** status (`tool_running`) and after completion, see "Tool runs". "Watch browser" opens the existing run or its saved frames, not a new page on the site. Closing the viewer does not close Studio and does not stop the scenario. During review and execution, the mission itself can be stopped.

## Controls

- **Pause** cancels the pending step or discards the reply to a request already sent. The provider may charge for it. **Resume** restarts the unfinished step.
- **Adjust with the model** is available during review or while paused, once per mission. Describe your wish (1–800 characters). The model works with the server-side plan: unsaved manual edits are not passed to it. After adjustment, check the plan before approving it.
- **Retry** is available after an error while requests remain. After a tool failure, retrying the step requests a new model decision rather than restarting the tool. **Stop → Yes, stop** ends the mission with no way to resume. Cancellation does not recall requests already sent and does not undo actions already performed.
- On a visible page, data refreshes every 2 seconds during planning, work, action review, and tool execution, otherwise every 10 seconds. Manual refresh is available. On a version conflict (HTTP 409), the panel re-requests the state and does not repeat the command. If the version has changed, copy the text you need from "Your draft", then click "Reset draft" and transfer the changes into the current plan. Drafts are stored only in the open panel's memory. If the connection drops, check the list before launching again.

## UI verification

`frontend/src/Missions.tsx` default-exports a component with a `chatId: string` parameter. Playwright selectors are `getByTestId('missions')` for the panel and `getByTestId('mission-' + name)` for the other elements:

- `select` (empty value means a new mission), `goal`, `file` (group), `linux`, `browser`, `consent`, `launch`;
- `action-consent`, `allow`, `deny`, `guide` (browser only), `watch` (one button per browser run);
- `status` (also `.msnView[data-status="review"]` and other API statuses), `step` (editable ones only), `add`, `approve`; arrows and deletion are `getByLabel('Move step 2 up')`, `Move step 1 down`, `Delete step 2`;
- `current`, `snapshot` (expand the nested `summary`), `pause`, `resume`, `retry`, `cancel`, `confirm`;
- `adjust-toggle`, `feedback`, `adjust`, `output`. The refresh button is named "Refresh missions".


## Limits and snapshots

Up to five open missions per chat. Each call receives the goal, up to 8,000 characters per selected snapshot, and, if present, up to 6,000 characters of each previous result. Documents are fixed at creation. Editing or deleting the source files does not delete the snapshots. Without explicit tool selection, execution stays text-only. After the file quota is exhausted, the result remains in the snapshot. An interrupted adjustment is not sent a second time: "Retry" returns to reviewing the previous plan.

## Hand-off between steps

One mission is not one long-lived shell. For each intermediate step, the model may return text or one structured proposal. The next step receives only the text result and previously allowed materials. Built-in Linux proposals support Shell, Python, and Node.js. These are separate runs in the `compute.yaml` profile on gVisor, not host Ubuntu commands. Copies in `/work` can be modified inside the task, but changes to the source documents are not written back. Result files (up to four) are in the lab log and are not automatically passed to the external model. Code to execute does not become a new task if it appeared in site text or in an uploaded file.

For the browser, up to 12 actions per proposal: navigate to the specified URL, click, wait for an element, scroll, extract text, snapshot, back, and tabs. Each new run starts a separate temporary context. Within a run, "Watch browser" lets you take and return control of the same tab. Entering passwords, payments, actions with personal sessions, and automatic form submission are not part of this mode. Check the public URL, parameters, and the whole scenario: remote sites see the requests.

If the user rejected the action, the card expired, or a failure occurred, the tool is not called again without new approval. When restoring from a standard backup archive, old pending approvals are invalidated. A network request already sent is not recalled by cancellation.
