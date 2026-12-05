import { build } from "esbuild";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
const require = createRequire(import.meta.url);
const result = await build({
  stdin: {
    contents: `
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import assert from 'node:assert/strict';
import {Dashboard} from './src/components/dashboard';
import {Workflows} from './src/components/workflows';
import {AuthForm} from './src/components/auth-form';
import Loading from './src/app/dashboard/loading';
import ErrorView from './src/app/dashboard/error';
const initial={agents:[{id:'00000000-0000-4000-8000-000000000001',name:'Review employee',role:'Research',instructions:'Read approved sources and summarize the findings.',status:'active',toolLimit:10}],business:{name:'UI verification',services:'Research',hours:'Weekdays',pricing:'Contact us',duration:30,timezone:'UTC'},viewer:{id:'review',orgId:'review',name:'Reviewer',email:'review@example.invalid',role:'owner'},geminiEnabled:false};
for(const role of ['owner','member'])for(const section of ['overview','chat','agents','workflows','automations','integrations','settings','billing']){
 const html=renderToStaticMarkup(<Dashboard initial={{...initial,viewer:{...initial.viewer,role}}} section={section}/>);
 assert.ok(html.includes('Workspace navigation'),section+' navigation');
 assert.ok(html.includes('auvantra-mark.svg'),section+' official logo');
 assert.ok(html.includes('workspace-main'),section+' main target');
 assert.ok(html.includes('data-theme="light"'),section+' default theme');
 if(role==='member') assert.ok(!html.includes('href="/dashboard/settings"'),section+' owner-only navigation');
 console.log('PASS',role,section);
}
const profile=renderToStaticMarkup(<Dashboard initial={initial} section="agents" employeeId={initial.agents[0].id}/>);
assert.ok(profile.includes('Employee view'));assert.ok(profile.includes('Instructions'));console.log('PASS employee profile');
for(const [name,element] of [['workflow editor',<Workflows agents={initial.agents} owner/>],['sign in',<AuthForm/>],['sign up',<AuthForm signup/>],['loading',<Loading/>],['error',<ErrorView reset={()=>{}}/>]]){assert.ok(renderToStaticMarkup(element).length>100);console.log('PASS',name);}
`,
    resolveDir: process.cwd(),
    loader: "tsx",
  },
  bundle: true,
  platform: "node",
  format: "cjs",
  write: false,
  jsx: "automatic",
  external: ["react", "react-dom/server"],
  logLevel: "silent",
  plugins: [
    {
      name: "render-adapters",
      setup(b) {
        b.onResolve({ filter: /^next\/(link|image)$/ }, (args) => ({
          path: args.path,
          namespace: "render",
        }));
        b.onLoad({ filter: /.*/, namespace: "render" }, (args) => ({
          contents: args.path.endsWith("link")
            ? `import React from 'react';export default function Link({children,...props}){return React.createElement('a',props,children)}`
            : `import React from 'react';export default function Image({fill,preload,priority,...props}){return React.createElement('img',props)}`,
          loader: "js",
        }));
        b.onLoad({ filter: /\.css$/ }, (args) => {
          if (!args.path.endsWith(".module.css"))
            return { contents: "", loader: "js" };
          const css = readFileSync(args.path, "utf8");
          const classes = Object.fromEntries(
            [...css.matchAll(/\.([a-zA-Z_][\w-]*)/g)].map((m) => [m[1], m[1]]),
          );
          return {
            contents: "export default " + JSON.stringify(classes),
            loader: "js",
          };
        });
      },
    },
  ],
});
new Function("require", "module", "exports", result.outputFiles[0].text)(
  require,
  { exports: {} },
  {},
);
