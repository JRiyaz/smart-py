# VS Code integration
# -------------------
# Recommended workflow:
# - Keep the Ruff extension's formatter/fix actions enabled on save for fast feedback.
# - Run these aliases on demand from a VS Code task for the full quality check.
# - A task can be bound to a keyboard shortcut with workbench.action.tasks.runTask.
#
# Example .vscode/tasks.json task (source this file because aliases are shell functions):
# {
#   "version": "2.0.0",
#   "tasks": [
#     {
#       "label": "Quality: Check current Python file",
#       "type": "shell",
#       "command": "source \"${workspaceFolder}/alias.sh\" && fix-ruff \"${file}\" && fix-flake \"${file}\" && fix-mypy \"${file}\" && fix-pylint \"${file}\"",
#       "problemMatcher": []
#     }
#   ]
# }
#
# Run it from Terminal > Run Task or the Command Palette. Add a Run on Save
# extension only if you specifically want these full checks after every save;
# they can slow editing compared with Ruff's built-in save actions.
#
# Install the command-line tools in the project environment with:
#   uv add --dev ruff flake8 flake8-cognitive-complexity mypy pylint
# Keep Ruff's rules consistent between the extension settings and fix-ruff
# (ideally configure shared rules in pyproject.toml).
#
# Note: if .vscode is a symlink to shared settings, put project-specific tasks
# in a project-local VS Code tasks file/configuration instead.

fix-ruff() {
    # uv add ruff
    if (( $# > 1 )); then
        uv run ruff format --no-cache --line-length 120 "$1"
        return $?
    fi

    uv run ruff check --select E,W,F,I,B,UP,SIM,C90,N --ignore E731 --fix --line-length 120 --no-cache "$1"

    uv run ruff format --no-cache --line-length 120 "$1"
}

fix-flake() {
	# uv add flake8 flake8-cognitive-complexity
	local cmd="uv run flake8 --max-cognitive-complexity=2 --max-line-length=120 --max-complexity=5 $1"
	$cmd
}

fix-mypy() {
    # uv add mypy
	local cmd="uv run mypy --strict $1"
	$cmd
}

fix-pylint() {
    # uv add pylint
	local cmd="uv run pylint --max-complexity=5 --max-branches=10 --max-statements=30 --max-args=5 $1"
	$cmd
}
