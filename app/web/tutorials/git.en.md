# Git · Files, commits, and branches

## Set up the repository
Select **Git** in project settings. Existing repositories report their status. For a new folder, choose **Initialize Repository** in the version control pane. Configure a Git author name and email on the project’s host before your first commit.

## Review and commit selected files
Click a file in Changes to see the diff. Use **+** to stage the files you want, enter a message, and click **Commit**. Unstaging keeps your edits. In **Commit History**, expand a commit to see its file list and right-click a file to locate it.

![Unstaged files in Git Changes](./screens/git-changes.webp)

![A commit listed in Git Commit History](./screens/git-history.webp)

## Branch, synchronize, and revert
Creating a branch switches to it. Set up the origin remote and publish the branch, then use pull and push once it has an upstream. To undo a commit, copy its hash from history and run the revert action to create a reversing commit.
