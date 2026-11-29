# SVN · Working copies and revisions

## Check out or bind a working copy
Use an SVN practice repository that contains the Pixel Farm template files. Choose **SVN** when creating a project or in connection settings, then enter the farm’s repository URL. Check out to an empty folder or bind an existing working copy for the same URL. The SVN client on the project’s host manages credentials.

## Commit selected files
Edit Pixel Farm’s `README.md` to explain how to open the game and use the shop. Open version control, click a file to review its diff, and check the files to commit. Enter a message and choose **Commit**. Unchecked files stay in the working copy. Expand the revision in **Commit History** to verify its paths.

![README.md selected in the Pixel Farm SVN working copy](./screens/svn-changes.webp)

## Update, revert, and branch
Update the working copy before committing as needed. To revert a revision, enter its number, review the reverse merge, and commit it. Create a branches directory at the repository root before branching from a clean working copy. Check out the branch URL as a new project.
