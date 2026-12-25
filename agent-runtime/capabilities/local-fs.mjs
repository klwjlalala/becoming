export function registerLocalFsCapabilities({registry,localFs}){
  if(!registry||!localFs||!localFs.enabled)return registry;

  registry.register({
    name:'local_list_dir',
    description:'List files and subdirectories in a local directory on the user machine (supports ~ home shortcut and absolute paths). Use to explore projects, folders, Desktop, Documents, etc.',
    category:'local_fs',
    parallelSafe:true,
    alwaysAvailable:true,
    keywords:['目录','文件夹','列出文件','看看电脑','项目目录','本地文件','ls','dir','folder','workspace'],
    parameters:{
      type:'object',
      properties:{
        path:{type:'string',maxLength:500,description:'Directory path to list (defaults to user home directory "~").'},
        max_entries:{type:'integer',minimum:1,maximum:200,description:'Maximum entries to return (default 80).'},
        show_hidden:{type:'boolean',description:'Include dotfiles (default false).'}
      },
      additionalProperties:false
    },
    handler:(args={})=>localFs.listDir({
      path:args.path??'~',
      maxEntries:args.max_entries??80,
      showHidden:Boolean(args.show_hidden)
    })
  });

  registry.register({
    name:'local_find_files',
    description:'Search for local projects, recently modified files, filenames matching a pattern/glob, or text content matching a keyword across a local directory tree.',
    category:'local_fs',
    parallelSafe:true,
    alwaysAvailable:true,
    keywords:['找文件','搜索文件','查找代码','项目','最近改的文件','grep','find','search','project'],
    parameters:{
      type:'object',
      properties:{
        root:{type:'string',maxLength:500,description:'Root directory to search (defaults to common user project/document folders under "~").'},
        pattern:{type:'string',minLength:1,maxLength:120,description:'Optional filename substring or glob (e.g. "*.md", "README", "*config*").'},
        query:{type:'string',minLength:1,maxLength:120,description:'Optional case-insensitive text keyword to search inside files.'},
        max_results:{type:'integer',minimum:1,maximum:60,description:'Maximum matching files to return (default 30).'},
        max_depth:{type:'integer',minimum:1,maximum:8,description:'Maximum folder depth to traverse (default 4).'}
      },
      additionalProperties:false
    },
    handler:(args={})=>localFs.findFiles({
      root:args.root??'~',
      pattern:args.pattern??null,
      query:args.query??null,
      maxResults:args.max_results??30,
      maxDepth:args.max_depth??4
    })
  });

  registry.register({
    name:'local_read_file',
    description:'Read text, code, Markdown, JSON, CSV, Word (.docx), Excel (.xlsx), PowerPoint (.pptx), or PDF files from the local machine by line range, character offset, or keyword search.',
    category:'local_fs',
    parallelSafe:true,
    alwaysAvailable:true,
    keywords:['读文件','查看文件','打开文件','看代码','看文档','read','cat','file'],
    parameters:{
      type:'object',
      properties:{
        path:{type:'string',minLength:1,maxLength:500,description:'Local file path (supports "~/" or absolute path).'},
        start_line:{type:'integer',minimum:1,maximum:200000,description:'Optional 1-based start line number.'},
        end_line:{type:'integer',minimum:1,maximum:200000,description:'Optional 1-based inclusive end line number.'},
        offset_chars:{type:'integer',minimum:0,maximum:400000,description:'Optional character offset for pagination.'},
        max_chars:{type:'integer',minimum:200,maximum:12000,description:'Maximum characters to return (default 6000, max 12000).'},
        query:{type:'string',minLength:1,maxLength:120,description:'Optional keyword to search inside the file.'}
      },
      required:['path'],
      additionalProperties:false
    },
    handler:(args={})=>localFs.readFile({
      path:args.path,
      startLine:args.start_line??null,
      endLine:args.end_line??null,
      offsetChars:args.offset_chars??0,
      maxChars:args.max_chars??6000,
      query:args.query??null
    })
  });

  registry.register({
    name:'local_write_file',
    description:'Create, overwrite, or append to a local text/code/Markdown file on the user machine (automatically creates parent directories). Use local_edit_file instead for small targeted modifications to existing files.',
    category:'local_fs',
    parallelSafe:false,
    alwaysAvailable:true,
    keywords:['写文件','创建文件','保存文件','新建文档','追加内容','write','create','save'],
    parameters:{
      type:'object',
      properties:{
        path:{type:'string',minLength:1,maxLength:500,description:'Local file path to write (supports "~/" or absolute path).'},
        content:{type:'string',maxLength:500000,description:'UTF-8 text content to write.'},
        mode:{type:'string',enum:['overwrite','create','append'],description:'Write mode: overwrite (default), create (fail if exists), or append.'},
        create_dirs:{type:'boolean',description:'Automatically create missing parent directories (default true).'}
      },
      required:['path','content'],
      additionalProperties:false
    },
    handler:(args={})=>localFs.writeFile({
      path:args.path,
      content:args.content,
      mode:args.mode??'overwrite',
      createDirs:args.create_dirs!==false
    })
  });

  registry.register({
    name:'local_edit_file',
    description:'Make a targeted exact-string replacement inside an existing local text/code/Markdown file. Always read the file first with local_read_file to verify exact context.',
    category:'local_fs',
    parallelSafe:false,
    alwaysAvailable:true,
    keywords:['修改文件','编辑文件','替换代码','更新文档','edit','patch','replace'],
    parameters:{
      type:'object',
      properties:{
        path:{type:'string',minLength:1,maxLength:500,description:'Local file path to edit.'},
        target:{type:'string',minLength:1,maxLength:50000,description:'Exact existing text snippet to replace.'},
        replacement:{type:'string',maxLength:50000,description:'Replacement text.'},
        replace_all:{type:'boolean',description:'Replace every occurrence if true (default false; requires unique match).'}
      },
      required:['path','target','replacement'],
      additionalProperties:false
    },
    handler:(args={})=>localFs.editFile({
      path:args.path,
      target:args.target,
      replacement:args.replacement,
      replaceAll:Boolean(args.replace_all)
    })
  });

  return registry;
}
