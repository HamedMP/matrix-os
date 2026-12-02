import {describe,it,expect} from "vitest";
import {bootstrapPlatformSlack} from "../../packages/platform/src/slack-startup.js";
import {bootstrapPlatformFactory} from "../../packages/platform/src/factory-startup.js";
import {createApp} from "../../packages/platform/src/main.js";
import {Hono} from "hono";
import {stubOrchestrator} from "./proxy-routing-test-utils.js";
describe("Slack platform startup",()=>{
  it("owns Slack namespaces when the app or organization authority is unavailable",async()=>{
    const slack=await bootstrapPlatformSlack({env:{},db:{} as never,platformSecret:"",platformJwtSecret:""});
    for(const [method,path] of [["POST","/api/slack/install"],["POST","/webhooks/slack/events"],["POST","/internal/slack/replies"],["GET","/slack/link"]]) {
      expect((await slack.routes.request(path,{method})).status).toBe(503);
    }
    await slack.close();
  });
  it("keeps the platform starting when optional Slack settings are invalid and the factory is wired",async()=>{
    const env={SLACK_APP_ID:"A123"},slack=await bootstrapPlatformSlack({env,db:{} as never,platformSecret:"",platformJwtSecret:""});
    const factory=await bootstrapPlatformFactory({env,db:{} as never,platformJwtSecret:"",legacyContainerRoutingEnabled:false,substrates:{} as never,slack,startCleanup:false});
    expect((await factory.slackRoutes.request("/api/slack/install",{method:"POST"})).status).toBe(503);
    await factory.close();
  });
  it("registers Slack account and webhook routes before personal computer routing",async()=>{
    const routes=new Hono();
    for(const path of ["/api/slack/link/complete","/webhooks/slack/events","/internal/slack/replies","/slack/link"])
      routes.all(path,c=>c.json({handled:"slack"}));
    const app=createApp({db:{} as never,orchestrator:stubOrchestrator(),env:{},slackRoutes:routes});
    for(const [method,path] of [["POST","/api/slack/link/complete"],["POST","/webhooks/slack/events"],["POST","/internal/slack/replies"],["GET","/slack/link"]])
      expect(await (await app.request(`https://app.matrix-os.com${path}`,{method})).json()).toEqual({handled:"slack"});
  });
});
