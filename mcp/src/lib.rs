mod calls;
#[cfg(test)]
mod tests;
mod tools;

use calls::Answer;
use flipflop_storage::{Refusal, Workspace};
use rmcp::model::{
    CallToolRequestParams, CallToolResponse, CallToolResult, ContentBlock, Implementation,
    ListResourcesResult, ListToolsResult, PaginatedRequestParams, ReadResourceRequestParams,
    ReadResourceResponse, ReadResourceResult, ServerCapabilities, ServerConfig,
};
use rmcp::service::RequestContext;
use rmcp::{ErrorData, RoleServer, ServerHandler, ServiceExt, transport::stdio};
use serde_json::{Value, json};
use std::error::Error;
use std::path::PathBuf;

const VIEWER_TYPE: &str = "text/html;profile=mcp-app";
const INSTRUCTIONS: &str = "Use list_circuits to find the user's saved circuits, then inspect_circuit to read one, test_circuit to test it, and replace_wire_driver to rewire it. Use show_circuit when asked to display an interactive circuit. Use simulate to compute output values for an input sequence.";

struct Agent<Folder> {
    viewer: &'static str,
    folder: Folder,
}

impl<Folder: Fn() -> Option<PathBuf>> Agent<Folder> {
    fn workspace(&self) -> Result<Workspace, Refusal> {
        match (self.folder)() {
            Some(folder) => Workspace::open(&folder),
            None => Err("Choose a circuit folder in the Flipflop app first.".into()),
        }
    }

    fn call(&self, tool: &str, arguments: &Value) -> Option<CallToolResult> {
        let on_folder =
            |action: fn(&Workspace, &Value) -> Answer| action(&self.workspace()?, arguments);
        let answer = match tool {
            "simulate" => calls::simulate(arguments),
            "show_circuit" => calls::show_circuit(arguments),
            "list_circuits" => on_folder(calls::list_circuits),
            "inspect_circuit" => on_folder(calls::inspect_circuit),
            "replace_wire_driver" => on_folder(calls::replace_wire_driver),
            "test_circuit" => on_folder(calls::test_circuit),
            _ => return None,
        };
        Some(answer.unwrap_or_else(|refusal| {
            CallToolResult::error(vec![ContentBlock::text(refusal.error)])
        }))
    }
}

impl<Folder: Fn() -> Option<PathBuf> + Send + Sync + 'static> ServerHandler for Agent<Folder> {
    fn get_info(&self) -> ServerConfig {
        let capabilities = ServerCapabilities::builder()
            .enable_tools()
            .enable_resources()
            .build();
        ServerConfig::new(capabilities)
            .with_server_info(Implementation::new("flipflop", env!("CARGO_PKG_VERSION")))
            .with_instructions(INSTRUCTIONS)
    }

    async fn list_tools(
        &self,
        _: Option<PaginatedRequestParams>,
        _: RequestContext<RoleServer>,
    ) -> Result<ListToolsResult, ErrorData> {
        Ok(ListToolsResult::with_all_items(tools::list()))
    }

    async fn call_tool(
        &self,
        CallToolRequestParams {
            name, arguments, ..
        }: CallToolRequestParams,
        _: RequestContext<RoleServer>,
    ) -> Result<CallToolResponse, ErrorData> {
        self.call(&name, &Value::Object(arguments.unwrap_or_default()))
            .map(Into::into)
            .ok_or_else(|| ErrorData::invalid_params(format!("Tool {name} not found"), None))
    }

    async fn list_resources(
        &self,
        _: Option<PaginatedRequestParams>,
        _: RequestContext<RoleServer>,
    ) -> Result<ListResourcesResult, ErrorData> {
        answer(json!({ "resources": [
            { "name": "Logic circuit view", "uri": tools::VIEWER, "mimeType": VIEWER_TYPE },
        ] }))
    }

    async fn read_resource(
        &self,
        ReadResourceRequestParams { uri, .. }: ReadResourceRequestParams,
        _: RequestContext<RoleServer>,
    ) -> Result<ReadResourceResponse, ErrorData> {
        if uri != tools::VIEWER {
            let missing = format!("Resource not found: {uri}");
            return Err(ErrorData::resource_not_found(missing, None));
        }
        answer::<ReadResourceResult>(json!({ "contents": [
            { "uri": uri, "mimeType": VIEWER_TYPE, "text": self.viewer },
        ] }))
        .map(Into::into)
    }
}

fn answer<T: serde::de::DeserializeOwned>(value: Value) -> Result<T, ErrorData> {
    serde_json::from_value(value)
        .map_err(|error| ErrorData::internal_error(error.to_string(), None))
}

pub fn serve(
    viewer: &'static str,
    folder: impl Fn() -> Option<PathBuf> + Send + Sync + 'static,
) -> Result<(), Box<dyn Error>> {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()?
        .block_on(async {
            let agent = Agent { viewer, folder };
            agent.serve(stdio()).await?.waiting().await?;
            Ok(())
        })
}
