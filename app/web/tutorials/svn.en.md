# SVN · Working copies and revisions

## Check out or bind a working copy
Choose **SVN** when creating a project or in connection settings. Enter the repository or trunk URL. Check out into an empty folder, or bind an existing working copy for the same URL. The SVN client on the project’s host manages credentials.

## Commit selected files
Changes are detected automatically. Click a file for its diff, check the files to include, and enter a commit message. Use **+** next to a new folder to manage its contents. Expand the resulting revision in **Commit History** to verify the changed paths.

![Checkboxes for SVN working copy changes](./screens/svn-changes.webp)

## Update, revert, and branch
Update the working copy before committing as needed. To revert a revision, enter its number, review the reverse merge, and commit it. Create a branches directory at the repository root before branching from a clean working copy. Check out the branch URL as a new project.
