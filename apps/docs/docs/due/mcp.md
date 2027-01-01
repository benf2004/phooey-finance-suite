# Connect an AI assistant to Due

A compatible assistant can use the Model Context Protocol (MCP) to work with your tasks. Start with read-only access to ask what’s due this week. Grant more access only if you want the assistant to change your planner.

## Choose a connection

1. Sign in to [Due on the web](https://due.phooey.foo/sign-in) and choose **AI Connections** in the sidebar. If the tab is hidden, select your name, find **AI Connections**, and choose **Manage connections**.
2. Select **New connection**. Choose **Connect an AI app** for OAuth sign-in or **Create an access key** for a tool that asks for a Bearer token.

![New connection offers Connect an AI app or Create an access key](../assets/due-choose.png)

## Sign in with OAuth

1. Select **Connect an AI app**, then **Copy address**. The hosted server is `https://due.phooey.foo/api/mcp`.
2. In your assistant’s app or connector settings, add a custom remote MCP server. Name it **Due**, paste the address, and choose **OAuth**. If asked, use Streamable HTTP and dynamic client registration.
3. Start the connection in the assistant. Sign in to the Due account that holds your tasks. Check the requesting app’s name and review the permissions before approving.
4. For a read-only test, leave **Read tasks** selected and clear **Create tasks** and **Edit tasks**. Return to Due, choose **Done**, and check **Your connections**.

![Due’s OAuth instructions and Copy address button for the MCP server](../assets/due-oauth.png)

For ChatGPT, use a custom MCP connection if your plan and workspace allow it. You may need developer mode. Follow the [ChatGPT setup steps](../mcp.md#connect-from-chatgpt) with Due’s server address and sign in to **Due**. You don’t need a Phooey Budget or Finance account.

## Use an access key

Use this option only if the client can store a private token securely.

1. Choose **Create an access key**. Give the connection a recognizable name, such as `Study assistant on laptop`.
2. Review the selected permissions and choose an expiration of 7, 30, or 90 days. Select **Create access key**.
3. Choose **Copy key** before closing the dialog. Due only displays the key once.
4. In the client’s secure credential settings, enter the key as the Bearer token for `https://due.phooey.foo/api/mcp`. Keep it out of chat messages, URLs, and screenshots.

![Create access key form with separate Read, Create, and Edit permissions and an expiration selector](../assets/due-key.png)

If you lose the key or share it accidentally, disconnect it and create a new one.

## Test and review access

Enable Due in a new conversation and ask “List my tasks due in the next seven days. Don’t change anything.” Compare the result with **Upcoming**. Data returned to the assistant may remain in that service’s conversation history.

| Permission | What it allows |
| --- | --- |
| Read tasks | View tasks and their descriptions. |
| Create tasks | Add new tasks to your planner. |
| Edit tasks | Update or complete existing tasks, including in bulk. |

Changes can take effect without a separate confirmation in Due. To check them, open **AI Connections** and expand **Recent activity**. An assistant cannot submit coursework through Due.

## Disconnect or change permissions

Select the app or key under **Your connections**, choose **Disconnect**, and confirm. This stops future access and leaves previous changes in place. To change permissions or replace an expired connection, set up a new one. Hiding the sidebar tab leaves connections active.

If the assistant can’t connect, check the full address including `/api/mcp`, the authentication type, and the expiration in **Connection details**. If you can read tasks but can’t change them, check the granted permissions and **Daily task changes** meter.
