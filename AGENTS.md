# Agent Instructions

This file supplements the shared agent instructions and defines only repository-specific grants allowed by the shared `external-operation-authorization` Skill.

## Pull Request Operations

This repository grants standing permission under "Pull request creation and state" in the shared `external-operation-authorization` Skill to create pull requests here within the scope of a delegated task.
Create the pull request ready for review when its head meets the applicable ready conditions under `execution-lifecycle-gate` step 13 (including "Three-layer final review order" where it applies) and the shared rules permit that state, or create it as a draft otherwise.
Creating a pull request early is optional, and the executor decides when to create it.
This grant does not supply the "Human notifications" grant required for a non-draft pull request or a transition to ready when people other than the user participate in this repository.
Merging, enabling auto-merge, and closing issues require separate authorization.
