export function registerFileCapabilities({registry,fileStore}){
  if(!registry||!fileStore)return registry;

  registry.register({
    name:'list_uploaded_files',
    description:'List all files uploaded by the user in the current conversation (returns file_id, name, kind, size_bytes, char_count, line_count, extraction_status, and preview). Use before reading when you need a file_id from an earlier turn.',
    category:'files',
    parallelSafe:true,
    alwaysAvailable:true,
    keywords:['文件','附件','上传','文档','读取','表格','Word','Excel','PPT','PDF','代码','file','upload','attachment','document'],
    parameters:{
      type:'object',
      properties:{
        limit:{type:'integer',minimum:1,maximum:50}
      },
      additionalProperties:false
    },
    handler:(args={},ctx={})=>{
      const conversationId=ctx.conversationId||'default';
      const files=fileStore.list(conversationId,{limit:args.limit??20});
      return {
        ok:true,
        conversation_id:conversationId,
        count:files.length,
        files
      };
    }
  });

  registry.register({
    name:'read_uploaded_file',
    description:'Read text content, a specific line range, or keyword search matches from a file uploaded by the user in the current conversation. Supports plain text, code, Markdown, CSV, JSON, Word (.docx), Excel (.xlsx), PowerPoint (.pptx), and PDF.',
    category:'files',
    parallelSafe:true,
    alwaysAvailable:true,
    keywords:['读取文件','查看文件','分析文件','文件内容','搜索文件','附件内容','read_file','uploaded_file','document'],
    parameters:{
      type:'object',
      properties:{
        file_id:{type:'string',minLength:36,maxLength:36,description:'UUID of the uploaded file in the current conversation.'},
        offset_chars:{type:'integer',minimum:0,maximum:400000,description:'Character offset for paginated reading (default 0).'},
        max_chars:{type:'integer',minimum:200,maximum:12000,description:'Maximum characters to return in one call (default 6000, max 12000).'},
        start_line:{type:'integer',minimum:1,maximum:200000,description:'Optional 1-based start line number for line-range reading.'},
        end_line:{type:'integer',minimum:1,maximum:200000,description:'Optional 1-based inclusive end line number.'},
        query:{type:'string',minLength:1,maxLength:120,description:'Optional case-insensitive keyword to search inside the file and return matching lines with context.'}
      },
      required:['file_id'],
      additionalProperties:false
    },
    handler:(args={},ctx={})=>{
      const conversationId=ctx.conversationId||'default';
      return fileStore.readContent({
        conversationId,
        fileId:args.file_id,
        offsetChars:args.offset_chars??0,
        maxChars:args.max_chars??6000,
        startLine:args.start_line??null,
        endLine:args.end_line??null,
        query:args.query??null
      });
    }
  });

  return registry;
}
