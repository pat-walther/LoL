import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import pdf from 'pdf-parse';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PDF_FILE = '2025-CPG-DIGITAL_Final_Secure.pdf';
const OUTPUT_DIR = 'output';
const MARKDOWN_FILE = path.join(OUTPUT_DIR, 'extracted-content.md');
const JSON_FILE = path.join(OUTPUT_DIR, 'extracted-content.json');

/**
 * Parse a single page and try to detect table structures
 */
function parsePageContent(pageText, pageNum) {
  const lines = pageText.split('\n');
  const content = {
    pageNumber: pageNum,
    rawText: pageText,
    sections: [],
    tables: [],
    paragraphs: []
  };

  let currentSection = null;
  let currentParagraph = [];
  let potentialTableLines = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();

    if (!line) {
      // Empty line - might signal end of paragraph or table
      if (currentParagraph.length > 0) {
        content.paragraphs.push(currentParagraph.join(' '));
        currentParagraph = [];
      }
      if (potentialTableLines.length > 0 && !isLikelyTable(potentialTableLines)) {
        potentialTableLines = [];
      }
      continue;
    }

    // Detect headers (lines that are all caps or end with specific patterns)
    if (isLikelyHeader(line)) {
      if (currentParagraph.length > 0) {
        content.paragraphs.push(currentParagraph.join(' '));
        currentParagraph = [];
      }
      currentSection = line;
      content.sections.push({
        title: line,
        content: []
      });
      continue;
    }

    // Detect table rows (multiple columns separated by spaces/tabs)
    if (isLikelyTableRow(line)) {
      potentialTableLines.push(line);
      if (potentialTableLines.length >= 2 && isLikelyTable(potentialTableLines)) {
        // We have a table
        if (currentParagraph.length > 0) {
          content.paragraphs.push(currentParagraph.join(' '));
          currentParagraph = [];
        }
        continue;
      }
    } else {
      // Not a table row
      if (potentialTableLines.length >= 2 && isLikelyTable(potentialTableLines)) {
        // Save the table we were building
        const table = parseTable(potentialTableLines);
        content.tables.push(table);
        potentialTableLines = [];
      } else {
        potentialTableLines = [];
      }
      currentParagraph.push(line);
    }
  }

  // Handle remaining content
  if (currentParagraph.length > 0) {
    content.paragraphs.push(currentParagraph.join(' '));
  }
  if (potentialTableLines.length >= 2 && isLikelyTable(potentialTableLines)) {
    const table = parseTable(potentialTableLines);
    content.tables.push(table);
  }

  return content;
}

/**
 * Check if a line is likely a header
 */
function isLikelyHeader(line) {
  // All caps, or ends with colon, or very short and bold-like
  if (line.length < 3) return false;

  const allCaps = line === line.toUpperCase() && /[A-Z]/.test(line);
  const endsWithColon = line.endsWith(':');
  const hasNumbers = /^\d+\./.test(line); // Numbered headers

  return allCaps || endsWithColon || hasNumbers;
}

/**
 * Check if a line looks like a table row
 */
function isLikelyTableRow(line) {
  // Has multiple segments separated by 2+ spaces or tabs
  const segments = line.split(/\s{2,}|\t+/).filter(s => s.trim().length > 0);
  return segments.length >= 2;
}

/**
 * Check if lines form a table
 */
function isLikelyTable(lines) {
  if (lines.length < 2) return false;

  // Check if lines have consistent column structure
  const columnCounts = lines.map(line =>
    line.split(/\s{2,}|\t+/).filter(s => s.trim().length > 0).length
  );

  const avgColumns = columnCounts.reduce((a, b) => a + b, 0) / columnCounts.length;
  const variance = columnCounts.every(count => Math.abs(count - avgColumns) <= 1);

  return variance && avgColumns >= 2;
}

/**
 * Parse table structure
 */
function parseTable(lines) {
  const rows = lines.map(line => {
    return line.split(/\s{2,}|\t+/)
      .filter(s => s.trim().length > 0)
      .map(cell => cell.trim());
  });

  return {
    headers: rows[0] || [],
    rows: rows.slice(1) || []
  };
}

/**
 * Convert parsed content to markdown
 */
function toMarkdown(pageContent) {
  let markdown = `\n## Page ${pageContent.pageNumber}\n\n`;

  // Add sections with their content
  if (pageContent.sections.length > 0) {
    pageContent.sections.forEach(section => {
      markdown += `### ${section.title}\n\n`;
    });
  }

  // Add paragraphs
  pageContent.paragraphs.forEach(para => {
    markdown += `${para}\n\n`;
  });

  // Add tables
  pageContent.tables.forEach((table, idx) => {
    markdown += `**Table ${idx + 1}:**\n\n`;

    if (table.headers.length > 0) {
      // Create markdown table
      markdown += '| ' + table.headers.join(' | ') + ' |\n';
      markdown += '| ' + table.headers.map(() => '---').join(' | ') + ' |\n';

      table.rows.forEach(row => {
        // Pad row to match header length
        while (row.length < table.headers.length) {
          row.push('');
        }
        markdown += '| ' + row.slice(0, table.headers.length).join(' | ') + ' |\n';
      });

      markdown += '\n';
    }
  });

  return markdown;
}

/**
 * Main extraction function
 */
async function extractPDF() {
  try {
    console.log('Starting PDF extraction...');

    // Check if PDF exists
    if (!fs.existsSync(PDF_FILE)) {
      console.error(`PDF file not found: ${PDF_FILE}`);
      console.log('\nPlease upload the PDF file to:', path.resolve(PDF_FILE));
      return;
    }

    // Create output directory
    if (!fs.existsSync(OUTPUT_DIR)) {
      fs.mkdirSync(OUTPUT_DIR, { recursive: true });
    }

    // Read PDF
    const dataBuffer = fs.readFileSync(PDF_FILE);

    console.log('Parsing PDF...');

    // Parse with pdf-parse to get page-by-page content
    const pdfData = await pdf(dataBuffer, {
      pagerender: async (pageData) => {
        // This function is called for each page
        const textContent = await pageData.getTextContent();
        const items = textContent.items;

        // Sort items by Y position (top to bottom) then X position (left to right)
        items.sort((a, b) => {
          const yDiff = Math.abs(a.transform[5] - b.transform[5]);
          if (yDiff > 5) { // If Y positions differ significantly, sort by Y
            return b.transform[5] - a.transform[5];
          }
          return a.transform[4] - b.transform[4]; // Otherwise sort by X
        });

        // Group items by line based on Y position
        const lines = [];
        let currentLine = [];
        let lastY = null;

        items.forEach(item => {
          const y = item.transform[5];

          if (lastY === null || Math.abs(y - lastY) > 5) {
            // New line
            if (currentLine.length > 0) {
              lines.push(currentLine);
            }
            currentLine = [item.str];
            lastY = y;
          } else {
            // Same line
            currentLine.push(item.str);
          }
        });

        if (currentLine.length > 0) {
          lines.push(currentLine);
        }

        // Join lines with newlines, preserve spacing within lines
        return lines.map(line => line.join(' ')).join('\n');
      }
    });

    console.log(`Extracted ${pdfData.numpages} pages`);

    // Process each page
    const allPages = [];
    let fullMarkdown = `# 2025 CPG Digital - Extracted Content\n\n`;
    fullMarkdown += `**Total Pages:** ${pdfData.numpages}\n`;
    fullMarkdown += `**Extracted:** ${new Date().toISOString()}\n\n`;
    fullMarkdown += `---\n`;

    // Since pdf-parse doesn't give us page-by-page breakdown easily,
    // we'll use a different approach with manual page rendering
    const pageTexts = await extractPageByPage(dataBuffer);

    pageTexts.forEach((pageText, index) => {
      const pageNum = index + 1;
      console.log(`Processing page ${pageNum}...`);

      const pageContent = parsePageContent(pageText, pageNum);
      allPages.push(pageContent);

      const markdown = toMarkdown(pageContent);
      fullMarkdown += markdown;
      fullMarkdown += '\n---\n';
    });

    // Save markdown
    fs.writeFileSync(MARKDOWN_FILE, fullMarkdown);
    console.log(`Markdown saved to: ${MARKDOWN_FILE}`);

    // Save JSON
    const jsonOutput = {
      metadata: {
        filename: PDF_FILE,
        totalPages: pdfData.numpages,
        extractedAt: new Date().toISOString(),
        info: pdfData.info
      },
      pages: allPages
    };

    fs.writeFileSync(JSON_FILE, JSON.stringify(jsonOutput, null, 2));
    console.log(`JSON saved to: ${JSON_FILE}`);

    // Create a structured database-like JSON
    const database = {
      document: {
        id: 'cpg-digital-2025',
        title: '2025 CPG Digital',
        totalPages: pdfData.numpages,
        extractedAt: new Date().toISOString()
      },
      sections: [],
      tables: [],
      content: []
    };

    // Extract all sections and tables across pages
    allPages.forEach(page => {
      page.sections.forEach(section => {
        database.sections.push({
          page: page.pageNumber,
          title: section.title
        });
      });

      page.tables.forEach((table, idx) => {
        database.tables.push({
          id: `page${page.pageNumber}_table${idx + 1}`,
          page: page.pageNumber,
          headers: table.headers,
          data: table.rows
        });
      });

      database.content.push({
        page: page.pageNumber,
        text: page.paragraphs
      });
    });

    const dbFile = path.join(OUTPUT_DIR, 'database.json');
    fs.writeFileSync(dbFile, JSON.stringify(database, null, 2));
    console.log(`Database JSON saved to: ${dbFile}`);

    console.log('\n✅ Extraction complete!');
    console.log('\nOutput files:');
    console.log(`  - Markdown: ${MARKDOWN_FILE}`);
    console.log(`  - Full JSON: ${JSON_FILE}`);
    console.log(`  - Database JSON: ${dbFile}`);

  } catch (error) {
    console.error('Error extracting PDF:', error);
    throw error;
  }
}

/**
 * Extract text page by page using pdf-parse
 */
async function extractPageByPage(dataBuffer) {
  const pages = [];

  // We need to render each page separately
  // pdf-parse doesn't provide great page separation, so we'll split by form feeds
  // or use a different approach

  const fullParse = await pdf(dataBuffer);

  // Split by common page markers or use heuristics
  // This is a simplified version - might need refinement based on actual PDF structure
  const text = fullParse.text;

  // Try to split by form feed characters or other page markers
  let pageTexts = text.split('\f'); // Form feed

  if (pageTexts.length === 1) {
    // No form feeds, try to estimate pages by content length
    // This is rough and might need adjustment
    const avgCharsPerPage = Math.ceil(text.length / fullParse.numpages);
    pageTexts = [];
    for (let i = 0; i < fullParse.numpages; i++) {
      const start = i * avgCharsPerPage;
      const end = Math.min((i + 1) * avgCharsPerPage, text.length);
      pageTexts.push(text.substring(start, end));
    }
  }

  return pageTexts;
}

// Run the extraction
extractPDF().catch(console.error);
