# Git · Files, commits, and branches

## Set up the repository
Choose **Git** when creating Pixel Farm from the template. An existing project can report its repository status or use **Initialize Repository** in the version control pane. Configure a Git author name and email on the project’s host. For practice, describe how to open `index.html` in `README.md` and add a separate `游玩说明.md` play guide.

## Review and commit selected files
Click `README.md` in **Changes** to review the diff. Use **+** to stage the files you want and commit with a message such as “Add Pixel Farm play instructions.” Expand the new entry in **Commit History** to check its files. Unstaging keeps the edits in your working copy.

![The Pixel Farm guide files in Git Changes](./screens/git-changes.webp)

![The Pixel Farm play instructions commit expanded in Git history](./screens/git-history.webp)

## Branch, synchronize, and revert
Creating a branch switches to it. Set up the origin remote and publish the branch, then use pull and push once it has an upstream. To undo a commit, copy its hash from history and run the revert action to create a reversing commit.
