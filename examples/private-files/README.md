# Private file intake

Use this command when a customer system places a file on a mounted folder or an SFTP sync process. It uploads one file through Rapidfolio's file API and starts a configured procedure with the returned file ID. The procedure must declare a `file` input matching `inputName` and accept `documentType`.

1. Copy `config.json` and set the procedure ID, environment, input name, and document type. Use a workspace API key permitted to run that environment. Keep the key in a secret manager, referenced by `apiKeyEnv`.
2. For a local installation, run `RAPID_WORKSPACE_API_KEY=... rapidfolio-private-files config.json /path/to/application.pdf`.
3. For a container installation, mount the config and file read-only, then run the same command with `node dist/files/cli.js`. The `Dockerfile.bridge` image includes it. In Kubernetes, use a Job or CronJob with the same image and mounted volumes.

The command prints the accepted run ID. It accepts CSV, TSV, XLSX, PDF, PNG, JPEG, TIFF, GIF, and BMP, up to 50 MiB. One invocation submits one file. The caller owns file discovery and scheduling; a successful exit is the signal to archive the input. A retry after upload but before an accepted run can upload the file again. A retry after an accepted run can start a second run, so callers should record the printed run ID and avoid replaying successful submissions. A durable folder watcher with recovery and exactly-once intake requires a stronger ingestion contract.

This path uses a workspace API key, separate from the Private Connection token used for outbound actions. The file travels from the customer agent to Rapidfolio because the procedure needs its contents. Do not use this path for a policy that requires the file to remain on the customer network.
